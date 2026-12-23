/**
 * What learners may upload, and how much, per tier.
 * The storage bucket repeats the per-file size and type limits (migration 20261224000000).
 */
import type { RoadmapTier } from "@/lib/billing/tiers";

export type SourceInputType = "pdf" | "pptx" | "docx" | "text" | "image";
export type SourceKind = "syllabus" | "material";
export type SourceMode = "general" | "syllabus" | "materials";

const MB = 1024 * 1024;

export interface FileRule {
  maxBytes: number;
  extensions: readonly string[];
  mimeTypes: readonly string[];
}

export const FILE_RULES: Record<SourceInputType, FileRule> = {
  pdf: { maxBytes: 25 * MB, extensions: ["pdf"], mimeTypes: ["application/pdf"] },
  pptx: {
    maxBytes: 25 * MB,
    extensions: ["pptx"],
    mimeTypes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  },
  docx: {
    maxBytes: 10 * MB,
    extensions: ["docx"],
    mimeTypes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  },
  text: { maxBytes: 2 * MB, extensions: ["txt", "md"], mimeTypes: ["text/plain", "text/markdown"] },
  image: { maxBytes: 10 * MB, extensions: ["jpg", "jpeg", "png", "webp"], mimeTypes: ["image/jpeg", "image/png", "image/webp"] },
};

/** Biggest photo we will hand to the AI (width × height) */
export const MAX_IMAGE_PIXELS = 40_000_000;
/** Photos of one syllabus */
export const MAX_SYLLABUS_IMAGES = 10;
/** A syllabus longer than this is almost certainly a textbook, not a syllabus */
export const MAX_SYLLABUS_PAGES = 30;
/** Everything one account keeps in storage */
export const ACCOUNT_STORAGE_BYTES = 200 * MB;
/** No single file is read beyond this many pages or slides */
export const MAX_PAGES_PER_FILE = 800;
/** Times a learner may retry reading one file */
export const MAX_SOURCE_RETRIES = 3;
/** Sources never attached to a roadmap are deleted after this long */
export const UNATTACHED_SOURCE_TTL_MS = 24 * 60 * 60 * 1000;

export interface SourceTierLimits {
  /** Own study materials allowed at all */
  materials: boolean;
  /** Material files per roadmap */
  maxFiles: number;
  /** Pages and slides across all materials of a roadmap */
  maxPages: number;
  /** Scanned pages or photos the AI may read (they cost far more than plain text) */
  visionPages: number;
}

export const SOURCE_TIER_LIMITS: Record<RoadmapTier, SourceTierLimits> = {
  free_trial: { materials: false, maxFiles: 0, maxPages: 0, visionPages: 5 },
  sprint: { materials: true, maxFiles: 2, maxPages: 100, visionPages: 20 },
  mastery: { materials: true, maxFiles: 5, maxPages: 300, visionPages: 60 },
  deep: { materials: true, maxFiles: 10, maxPages: 800, visionPages: 150 },
};

export function isSourceMode(value: unknown): value is SourceMode {
  return value === "general" || value === "syllabus" || value === "materials";
}

/** File extension used in storage for a type and the learner's original name */
export function storageExtension(type: SourceInputType, fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (type === "text") return ext === "md" ? "md" : "txt";
  if (type === "image") return ext === "png" ? "png" : ext === "webp" ? "webp" : "jpg";
  return type;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  pptx: FILE_RULES.pptx.mimeTypes[0],
  docx: FILE_RULES.docx.mimeTypes[0],
  txt: "text/plain",
  md: "text/markdown",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Content type stored with a file, from its storage extension */
export function mimeForExtension(ext: string): string {
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

/** Type a file claims to be from its name and browser-reported MIME type (checked again from its bytes later) */
export function claimedType(fileName: string, mimeType: string): SourceInputType | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  for (const [type, rule] of Object.entries(FILE_RULES) as [SourceInputType, FileRule][]) {
    if (!rule.extensions.includes(ext)) continue;
    // Browsers report "" or octet-stream for some files; a contradicting type is refused
    if (mimeType && mimeType !== "application/octet-stream" && !rule.mimeTypes.includes(mimeType)) return null;
    return type;
  }
  return null;
}

/** A display title from a file name: no path, no extension, no control characters */
export function titleFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const noExt = base.replace(/\.[a-z0-9]{1,5}$/i, "");
  return noExt.replace(/[\u0000-\u001F\u007F-\u009F<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled";
}
