"use client";
/**
 * Browser side of the learner's own files: upload straight to private storage through a one-file signed link,
 * then ask the server to read it step by step. Every check that matters happens again on the server.
 */
import { createClient } from "@/lib/supabase/client";
import { claimedType, FILE_RULES, type SourceKind } from "./limits";

export interface SourceView {
  id: string;
  kind: SourceKind;
  inputType: "pdf" | "pptx" | "docx" | "text" | "image";
  title: string;
  status: "pending" | "extracting" | "ready" | "failed";
  error: string | null;
  pageCount: number;
  byteSize: number;
  tokens: number;
  flaggedCount: number;
  pendingVision: number;
  pieces: number;
  notes: string[];
  attached: boolean;
  canRetry: boolean;
  hasFile: boolean;
}

export interface SyllabusItemView {
  id?: string;
  level: number;
  code: string;
  title: string;
  details: string;
  weight: number | null;
  uncertain: boolean;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Something went wrong. Please try again.");
  return data as T;
}

/** Checks a file in the browser first, so obvious problems never reach the server */
export function precheckFile(file: File, kind: SourceKind): string | null {
  const type = claimedType(file.name, file.type);
  if (!type) return `${file.name}: use a PDF, PowerPoint (.pptx), Word (.docx), text or markdown file${kind === "syllabus" ? ", or a photo" : ""}.`;
  if (type === "image" && kind !== "syllabus") return `${file.name}: photos can only be used for a syllabus.`;
  if (file.size > FILE_RULES[type].maxBytes) return `${file.name} is over the ${Math.round(FILE_RULES[type].maxBytes / 1024 / 1024)} MB limit.`;
  if (file.size === 0) return `${file.name} is empty.`;
  return null;
}

/** Reads a source step by step until it is ready or failed, reporting progress */
export async function processUntilDone(id: string, onUpdate?: (s: SourceView) => void): Promise<SourceView> {
  let last: SourceView | null = null;
  for (let i = 0; i < 300; i++) {
    const { source, done } = await call<{ source: SourceView; done: boolean }>(`/api/sources/${encodeURIComponent(id)}/process`, { method: "POST", body: "{}" });
    last = source;
    onUpdate?.(source);
    if (done || source.status === "failed") return source;
    await new Promise((r) => setTimeout(r, source.status === "extracting" ? 600 : 1500));
  }
  if (!last) throw new Error("Reading the file timed out.");
  return last;
}

/** Uploads one file and reads it */
export async function uploadSource(file: File, kind: SourceKind, onUpdate?: (s: SourceView) => void): Promise<SourceView> {
  const problem = precheckFile(file, kind);
  if (problem) throw new Error(problem);
  const { source, upload } = await call<{ source: SourceView; upload: { bucket: string; path: string; token: string; contentType: string } }>(
    "/api/sources",
    { method: "POST", body: JSON.stringify({ kind, fileName: file.name, mimeType: file.type, byteSize: file.size }) }
  );
  onUpdate?.(source);
  const { error } = await createClient().storage.from(upload.bucket).uploadToSignedUrl(upload.path, upload.token, file, {
    contentType: upload.contentType,
    upsert: false,
  });
  if (error) {
    await deleteSource(source.id).catch(() => undefined);
    throw new Error(`${file.name} could not be uploaded. Check your connection and try again.`);
  }
  return processUntilDone(source.id, onUpdate);
}

export async function pasteSyllabus(text: string, title: string): Promise<SourceView> {
  const { source } = await call<{ source: SourceView }>("/api/sources", { method: "POST", body: JSON.stringify({ kind: "syllabus", text, title }) });
  return source;
}

export async function deleteSource(id: string): Promise<void> {
  await call(`/api/sources/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function readSyllabus(sourceIds: string[]): Promise<{ primarySourceId: string; courseTitle: string; items: SyllabusItemView[] }> {
  return call("/api/sources/syllabus", { method: "POST", body: JSON.stringify({ sourceIds }) });
}

export async function saveSyllabus(sourceId: string, items: SyllabusItemView[]): Promise<SyllabusItemView[]> {
  const { items: saved } = await call<{ items: SyllabusItemView[] }>("/api/sources/syllabus", {
    method: "PUT",
    body: JSON.stringify({
      sourceId,
      items: items.map((i) => ({ level: i.level, code: i.code, title: i.title, details: i.details, weight: i.weight })),
    }),
  });
  return saved;
}

/** After a materials roadmap is created: read its scanned pages in the background (charged to the roadmap) */
export function continueReadingSources(sources: SourceView[]): void {
  for (const s of sources) {
    if (s.kind === "material" && s.pendingVision > 0) void processUntilDone(s.id).catch(() => undefined);
  }
}
