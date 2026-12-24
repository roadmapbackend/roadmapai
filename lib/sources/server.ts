/**
 * Server-side work on learning sources: reading files from storage, de-duplicating, extracting,
 * having the AI read scanned pages, and keeping each source's outline and counters right.
 * Every query here runs with the service role, so every one of them filters by the owner's user id.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TokenUsage } from "@/lib/usage";
import type { RoadmapTier } from "@/lib/billing/tiers";
import { materialPlanItems, syllabusPlanItems, type PlanItem, type SyllabusRow } from "./planning";
import {
  ACCOUNT_STORAGE_BYTES,
  MAX_PAGES_PER_FILE,
  MAX_SOURCE_RETRIES,
  MAX_SYLLABUS_IMAGES,
  MAX_SYLLABUS_PAGES,
  SOURCE_TIER_LIMITS,
  UNATTACHED_SOURCE_TTL_MS,
  type SourceMode,
  type SourceInputType,
  type SourceKind,
} from "./limits";
import { sha256Hex, SourceFileError } from "./detect";
import { buildOutline, chunkBlocks } from "./chunk";
import { countPages, extractSource, verifyFile } from "./index";
import type { OutlineEntry, SourceChunk } from "./types";
import { pdfPageImages, photoPart, transcribeImages, VISION_PAGES_PER_CALL } from "./vision";

export const SOURCES_BUCKET = "learning-sources";
/** AI tokens an account may spend reading syllabus photos and scans in a day (about 40 pages) */
export const SYLLABUS_VISION_DAILY_TOKENS = 72_000;

/** AI tokens spent on syllabus pages in the last 24 hours (they are read before any roadmap budget exists) */
export async function syllabusVisionSpentToday(admin: SupabaseClient, userId: string): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data } = await admin
    .from("learning_sources")
    .select("ai_tokens_spent")
    .eq("user_id", userId)
    .eq("kind", "syllabus")
    .gte("created_at", since);
  return (data ?? []).reduce((n, r) => n + Number(r.ai_tokens_spent ?? 0), 0);
}
/** PDF pages read for text in one request (well inside the 60 s limit) */
const PDF_PAGES_PER_PASS = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

export interface SourceRow {
  id: string;
  user_id: string;
  roadmap_id: string | null;
  kind: SourceKind;
  input_type: SourceInputType;
  title: string;
  storage_path: string | null;
  byte_size: number;
  sha256: string | null;
  page_count: number;
  status: "pending" | "extracting" | "ready" | "failed";
  error: string | null;
  retries: number;
  progress_cursor: number;
  extracted_tokens: number;
  ai_tokens_spent: number;
  flagged_count: number;
  outline: OutlineEntry[];
  vision_pages: number[];
  notes: string[];
  created_at: string;
  updated_at: string;
}

const SOURCE_COLUMNS =
  "id, user_id, roadmap_id, kind, input_type, title, storage_path, byte_size, sha256, page_count, status, error, retries, progress_cursor, extracted_tokens, ai_tokens_spent, flagged_count, outline, vision_pages, notes, created_at, updated_at";

export async function getOwnedSource(admin: SupabaseClient, userId: string, id: string): Promise<SourceRow | null> {
  if (!isUuid(id)) return null;
  const { data } = await admin.from("learning_sources").select(SOURCE_COLUMNS).eq("id", id).eq("user_id", userId).maybeSingle();
  return (data as SourceRow | null) ?? null;
}

/** What the browser is told about a source: no storage paths, hashes or internals */
export function publicSource(s: SourceRow) {
  return {
    id: s.id,
    kind: s.kind,
    inputType: s.input_type,
    title: s.title,
    status: s.status,
    error: s.error,
    pageCount: s.page_count,
    byteSize: s.byte_size,
    tokens: s.extracted_tokens,
    flaggedCount: s.flagged_count,
    pendingVision: s.vision_pages.length,
    pieces: s.outline.length,
    notes: s.notes,
    attached: Boolean(s.roadmap_id),
    canRetry: s.status === "failed" && s.retries < MAX_SOURCE_RETRIES && Boolean(s.storage_path),
    hasFile: Boolean(s.storage_path),
  };
}

export async function accountStorageUsed(admin: SupabaseClient, userId: string): Promise<number> {
  const { data } = await admin.from("learning_sources").select("byte_size").eq("user_id", userId).not("storage_path", "is", null);
  return (data ?? []).reduce((n, r) => n + Number(r.byte_size ?? 0), 0);
}

/** Deletes sources that never made it into a roadmap (or whose roadmap was deleted), files included */
export async function cleanupStaleSources(admin: SupabaseClient, userId: string | null, limit = 25): Promise<number> {
  const cutoff = new Date(Date.now() - UNATTACHED_SOURCE_TTL_MS).toISOString();
  let query = admin.from("learning_sources").select("id, storage_path").is("roadmap_id", null).lt("created_at", cutoff).limit(limit);
  if (userId) query = query.eq("user_id", userId);
  const { data } = await query;
  if (!data?.length) return 0;
  const paths = data.map((r) => r.storage_path).filter((p): p is string => typeof p === "string");
  if (paths.length) await admin.storage.from(SOURCES_BUCKET).remove(paths);
  await admin.from("learning_sources").delete().in("id", data.map((r) => r.id));
  return data.length;
}

export async function deleteSourceFile(admin: SupabaseClient, s: Pick<SourceRow, "id" | "user_id" | "storage_path">): Promise<void> {
  if (!s.storage_path) return;
  await admin.storage.from(SOURCES_BUCKET).remove([s.storage_path]);
  await admin.from("learning_sources").update({ storage_path: null, updated_at: new Date().toISOString() }).eq("id", s.id).eq("user_id", s.user_id);
}

async function nextOrdinal(admin: SupabaseClient, sourceId: string): Promise<number> {
  const { data } = await admin.from("source_chunks").select("ordinal").eq("source_id", sourceId).order("ordinal", { ascending: false }).limit(1);
  return data?.length ? Number(data[0].ordinal) + 1 : 0;
}

export async function insertChunks(admin: SupabaseClient, s: Pick<SourceRow, "id" | "user_id">, chunks: SourceChunk[]): Promise<void> {
  for (let i = 0; i < chunks.length; i += 100) {
    const rows = chunks.slice(i, i + 100).map((c) => ({
      source_id: s.id,
      user_id: s.user_id,
      ordinal: c.ordinal,
      page_start: c.pageStart,
      page_end: c.pageEnd,
      heading: c.heading ?? "",
      content: c.content,
      token_estimate: c.tokenEstimate,
      flagged: c.flagged,
      flag_reason: c.flagReason,
    }));
    const { error } = await admin.from("source_chunks").insert(rows);
    if (error) throw new Error(`Saving pieces failed: ${error.message}`);
  }
}

/** Rebuilds the outline and counters from the stored pieces */
async function refreshSummary(admin: SupabaseClient, s: SourceRow, patch: Partial<SourceRow>): Promise<SourceRow> {
  const { data } = await admin
    .from("source_chunks")
    .select("ordinal, page_start, page_end, heading, content, token_estimate, flagged, flag_reason")
    .eq("source_id", s.id)
    .order("ordinal", { ascending: true })
    .limit(5000);
  const chunks: SourceChunk[] = (data ?? []).map((r) => ({
    ordinal: Number(r.ordinal),
    pageStart: r.page_start,
    pageEnd: r.page_end,
    heading: r.heading || null,
    content: String(r.content),
    tokenEstimate: Number(r.token_estimate),
    flagged: Boolean(r.flagged),
    flagReason: r.flag_reason,
  }));
  const next = {
    ...patch,
    outline: buildOutline(chunks),
    extracted_tokens: chunks.filter((c) => !c.flagged).reduce((n, c) => n + c.tokenEstimate, 0),
    flagged_count: chunks.filter((c) => c.flagged).length,
    updated_at: new Date().toISOString(),
  };
  const { data: updated, error } = await admin
    .from("learning_sources")
    .update(next)
    .eq("id", s.id)
    .eq("user_id", s.user_id)
    .select(SOURCE_COLUMNS)
    .single();
  if (error) throw new Error(`Updating source failed: ${error.message}`);
  return updated as SourceRow;
}

async function markFailed(admin: SupabaseClient, s: SourceRow, message: string, deleteFile: boolean): Promise<SourceRow> {
  if (deleteFile && s.storage_path) await admin.storage.from(SOURCES_BUCKET).remove([s.storage_path]);
  const { data } = await admin
    .from("learning_sources")
    .update({
      status: "failed",
      error: message.slice(0, 300),
      retries: s.retries + 1,
      ...(deleteFile ? { storage_path: null } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", s.id)
    .eq("user_id", s.user_id)
    .select(SOURCE_COLUMNS)
    .single();
  return (data as SourceRow) ?? { ...s, status: "failed", error: message };
}

async function download(admin: SupabaseClient, path: string): Promise<Uint8Array> {
  const { data, error } = await admin.storage.from(SOURCES_BUCKET).download(path);
  if (error || !data) throw new SourceFileError("The upload didn't arrive. Please upload the file again.");
  return new Uint8Array(await data.arrayBuffer());
}

/** Copies pieces from an identical file the learner already uploaded, instead of reading it again */
async function copyFromDuplicate(admin: SupabaseClient, s: SourceRow, sha: string): Promise<SourceRow | null> {
  const { data: twin } = await admin
    .from("learning_sources")
    .select(SOURCE_COLUMNS)
    .eq("user_id", s.user_id)
    .eq("sha256", sha)
    .eq("kind", s.kind)
    .eq("status", "ready")
    .neq("id", s.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!twin) return null;
  const t = twin as SourceRow;
  // Only copy a twin whose scanned pages are all read, so nothing is half-copied
  if (t.vision_pages.length) return null;
  const { data: rows } = await admin
    .from("source_chunks")
    .select("ordinal, page_start, page_end, heading, content, token_estimate, flagged, flag_reason")
    .eq("source_id", t.id)
    .eq("user_id", s.user_id)
    .order("ordinal", { ascending: true })
    .limit(5000);
  await admin.from("source_chunks").delete().eq("source_id", s.id);
  await insertChunks(
    admin,
    s,
    (rows ?? []).map((r) => ({
      ordinal: Number(r.ordinal),
      pageStart: r.page_start,
      pageEnd: r.page_end,
      heading: r.heading || null,
      content: String(r.content),
      tokenEstimate: Number(r.token_estimate),
      flagged: Boolean(r.flagged),
      flagReason: r.flag_reason,
    }))
  );
  return refreshSummary(admin, s, {
    status: "ready",
    error: null,
    page_count: t.page_count,
    progress_cursor: t.page_count,
    vision_pages: [],
    notes: [...t.notes, "You uploaded this file before, so it was not read again."],
  });
}

export interface ProcessOutcome {
  source: SourceRow;
  /** AI usage spent in this step, to be charged by the caller */
  usage: TokenUsage | null;
}

/**
 * One step of reading a source. Call repeatedly until it is ready or failed:
 * text pages first (a few hundred per step), then scanned pages with the AI, a few per step.
 * Scanned pages of materials are read only once the source belongs to a roadmap, whose budget pays.
 */
export async function processStep(
  admin: SupabaseClient,
  s: SourceRow,
  options: { allowVision: boolean }
): Promise<ProcessOutcome> {
  if (s.status === "failed" && s.retries >= MAX_SOURCE_RETRIES) return { source: s, usage: null };
  if (!s.storage_path) {
    // Pasted text is ready as soon as it is saved; a deleted file cannot be read again
    return { source: s.status === "ready" ? s : await markFailed(admin, s, "The file is no longer stored. Upload it again.", false), usage: null };
  }
  const textDone = s.status === "ready" || (s.status === "extracting" && s.progress_cursor >= s.page_count && s.page_count > 0);
  if (textDone && (!s.vision_pages.length || !options.allowVision)) {
    if (s.status === "extracting") return { source: await refreshSummary(admin, s, { status: "ready" }), usage: null };
    return { source: s, usage: null };
  }

  // Claim the source so two requests never read it at once
  const fromStatus = s.status;
  const { data: claimed } = await admin
    .from("learning_sources")
    // A ready source stays ready while its scanned pages are read, so lessons keep finding its text
    .update({ status: fromStatus === "ready" ? "ready" : "extracting", updated_at: new Date().toISOString() })
    .eq("id", s.id)
    .eq("user_id", s.user_id)
    .eq("status", fromStatus)
    // Optimistic lock: a second request for the same source finds updated_at already changed
    .eq("updated_at", s.updated_at)
    .select(SOURCE_COLUMNS)
    .maybeSingle();
  if (!claimed) return { source: s, usage: null };
  let cur = claimed as SourceRow;

  let bytes: Uint8Array;
  try {
    bytes = await download(admin, s.storage_path);
  } catch (err) {
    return { source: await markFailed(admin, cur, (err as Error).message, false), usage: null };
  }

  try {
    if (!textDone) {
      // First pass: check the file thoroughly
      if (cur.progress_cursor === 0) {
        await verifyFile(bytes, cur.input_type);
        const sha = await sha256Hex(bytes);
        const pages = await countPages(bytes, cur.input_type);
        if (cur.kind === "syllabus" && pages > MAX_SYLLABUS_PAGES) {
          throw new SourceFileError(`A syllabus can be at most ${MAX_SYLLABUS_PAGES} pages. Upload just the syllabus, not the textbook.`);
        }
        const used = (await accountStorageUsed(admin, cur.user_id)) - cur.byte_size + bytes.length;
        if (used > ACCOUNT_STORAGE_BYTES) throw new SourceFileError("Your uploads use all 200 MB of your storage. Delete old roadmaps' files first.");
        const { data: updated } = await admin
          .from("learning_sources")
          .update({ sha256: sha, byte_size: bytes.length, page_count: Math.min(pages, MAX_PAGES_PER_FILE), error: null })
          .eq("id", cur.id)
          .eq("user_id", cur.user_id)
          .select(SOURCE_COLUMNS)
          .single();
        cur = updated as SourceRow;
        const copied = await copyFromDuplicate(admin, cur, sha);
        if (copied) return { source: copied, usage: null };
        await admin.from("source_chunks").delete().eq("source_id", cur.id);
      }

      const from = cur.progress_cursor + 1;
      const to = cur.input_type === "pdf" ? Math.min(cur.page_count, from + PDF_PAGES_PER_PASS - 1) : cur.page_count;
      const result = await extractSource(bytes, cur.input_type, { from, to });
      const chunks = chunkBlocks(result.blocks, await nextOrdinal(admin, cur.id));
      await insertChunks(admin, cur, chunks);
      const allVision = [...cur.vision_pages, ...result.visionPages];
      const notes = [...new Set([...cur.notes, ...result.warnings])].slice(0, 12);
      const nowDone = cur.input_type !== "pdf" || to >= cur.page_count;
      let vision = allVision;
      if (nowDone && cur.kind === "syllabus" && vision.length > MAX_SYLLABUS_IMAGES) {
        notes.push(`Only the first ${MAX_SYLLABUS_IMAGES} scanned pages of the syllabus are read.`);
        vision = vision.slice(0, MAX_SYLLABUS_IMAGES);
      }
      cur = await refreshSummary(admin, cur, {
        progress_cursor: nowDone ? cur.page_count : to,
        page_count: cur.input_type === "pdf" ? cur.page_count : result.pageCount,
        vision_pages: vision,
        notes,
        // Text is usable now; scanned pages are added as they are read
        status: nowDone && (!vision.length || !options.allowVision) ? "ready" : "extracting",
      });
      return { source: cur, usage: null };
    }

    // Scanned pages and photos
    const batch = cur.vision_pages.slice(0, VISION_PAGES_PER_CALL);
    const images = cur.input_type === "image" ? [{ page: 1, part: photoPart(bytes) }] : await pdfPageImages(bytes, batch);
    const read = await transcribeImages(images, cur.user_id);
    const noImage = batch.filter((p) => !images.some((i) => i.page === p));
    read.illegible.push(...noImage);
    const usage = read.usage;
    const chunks = chunkBlocks(read.blocks, await nextOrdinal(admin, cur.id));
    await insertChunks(admin, cur, chunks);
    const remaining = cur.vision_pages.filter((p) => !batch.includes(p));
    const notes = [...cur.notes];
    if (read.illegible.length) notes.push(`Page${read.illegible.length === 1 ? "" : "s"} ${read.illegible.join(", ")} could not be read clearly.`);
    const spent = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    cur = await refreshSummary(admin, cur, {
      vision_pages: remaining,
      notes: [...new Set(notes)].slice(0, 12),
      ai_tokens_spent: cur.ai_tokens_spent + spent,
      status: remaining.length && fromStatus !== "ready" ? "extracting" : "ready",
    });
    // Syllabus photos are not kept once read
    if (!remaining.length && cur.kind === "syllabus" && cur.input_type === "image") await deleteSourceFile(admin, cur);
    return { source: { ...cur, storage_path: cur.kind === "syllabus" && cur.input_type === "image" && !remaining.length ? null : cur.storage_path }, usage };
  } catch (err) {
    if (err instanceof SourceFileError) return { source: await markFailed(admin, cur, err.message, true), usage: null };
    console.error("[sources] processing error:", err);
    const failed = cur.retries + 1 >= MAX_SOURCE_RETRIES;
    const { data } = await admin
      .from("learning_sources")
      .update({
        status: failed ? "failed" : fromStatus === "ready" ? "ready" : "pending",
        error: "Reading this file failed. Try again in a minute.",
        retries: cur.retries + 1,
        updated_at: new Date().toISOString(),
      })
      .eq("id", cur.id)
      .eq("user_id", cur.user_id)
      .select(SOURCE_COLUMNS)
      .single();
    return { source: (data as SourceRow) ?? cur, usage: null };
  }
}


/** Replaces a syllabus's items, keeping their order and nesting */
export async function saveSyllabusItems(
  admin: SupabaseClient,
  s: Pick<SourceRow, "id" | "user_id">,
  items: import("./syllabus").SyllabusItemDraft[]
): Promise<{ id: string; parentId: string | null; ordinal: number; level: number; code: string; title: string; details: string; weight: number | null; uncertain: boolean }[]> {
  await admin.from("syllabus_items").delete().eq("source_id", s.id).eq("user_id", s.user_id);
  const parents: (string | null)[] = [null, null, null];
  const rows = items.map((it, ordinal) => {
    const id = crypto.randomUUID();
    const parentId = it.level === 0 ? null : (parents[it.level - 1] ?? null);
    parents[it.level] = id;
    for (let l = it.level + 1; l < 3; l++) parents[l] = null;
    return { id, parentId, ordinal, level: it.level, code: it.code, title: it.title, details: it.details, weight: it.weight, uncertain: it.uncertain };
  });
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await admin.from("syllabus_items").insert(
      rows.slice(i, i + 200).map((r) => ({
        id: r.id,
        source_id: s.id,
        user_id: s.user_id,
        parent_id: r.parentId,
        ordinal: r.ordinal,
        code: r.code,
        title: r.title,
        details: r.details,
        weight: r.weight,
        uncertain: r.uncertain,
      }))
    );
    if (error) throw new Error(`Saving the syllabus failed: ${error.message}`);
  }
  return rows;
}

// ---------- Roadmaps built from sources ----------


export interface RoadmapSourcesError {
  status: number;
  code: string;
  error: string;
}

export interface RoadmapSources {
  mode: Exclude<SourceMode, "general">;
  sources: SourceRow[];
  items: PlanItem[];
}

/**
 * Checks the files chosen for a new roadmap (owned, not in another roadmap, read, right kind, within the tier)
 * and builds the planner's items. Used by both planning and provisioning, so neither trusts the browser.
 */
export const MODES_NEED_PASS: RoadmapSourcesError = {
  status: 402,
  code: "MODES_NEED_PASS",
  error: "Learning from your syllabus or your own materials needs a paid roadmap pass. Unlock it on the billing page.",
};

/**
 * Whether this account may upload or read sources before a roadmap exists: a test account, or one
 * holding a paid pass it hasn't used yet. Free accounts get general mode only.
 */
export async function hasSourceModesAccess(admin: SupabaseClient, userId: string): Promise<boolean> {
  const [{ data: profile }, { data: order }] = await Promise.all([
    admin.from("profiles").select("billing_exempt").eq("id", userId).maybeSingle(),
    admin
      .from("roadmap_orders")
      .select("id")
      .eq("user_id", userId)
      .eq("purpose", "new_roadmap")
      .eq("status", "paid")
      .limit(1)
      .maybeSingle(),
  ]);
  return profile?.billing_exempt === true || Boolean(order);
}

export async function loadRoadmapSources(
  admin: SupabaseClient,
  userId: string,
  mode: SourceMode,
  rawIds: unknown,
  tier: RoadmapTier
): Promise<RoadmapSources | RoadmapSourcesError | null> {
  if (mode === "general") return null;
  // Syllabus and materials modes are paid features: a free starter roadmap is general only
  if (tier === "free_trial") return MODES_NEED_PASS;
  const ids = Array.isArray(rawIds) ? rawIds.filter(isUuid) : [];
  if (!ids.length || ids.length !== (rawIds as unknown[]).length || new Set(ids).size !== ids.length || ids.length > 10) {
    return { status: 400, code: "SOURCES_INVALID", error: "Choose the files for this roadmap again." };
  }
  const { data } = await admin.from("learning_sources").select(SOURCE_COLUMNS).eq("user_id", userId).in("id", ids);
  const rows = (data ?? []) as SourceRow[];
  if (rows.length !== ids.length) return { status: 404, code: "SOURCES_INVALID", error: "Some of your files were not found. Upload them again." };
  const sources = ids.map((id) => rows.find((r) => r.id === id)!);
  const wantKind = mode === "syllabus" ? "syllabus" : "material";
  for (const s of sources) {
    if (s.kind !== wantKind) return { status: 400, code: "SOURCES_INVALID", error: "These files don't match the chosen mode." };
    if (s.roadmap_id) return { status: 409, code: "SOURCES_IN_USE", error: `"${s.title}" already belongs to another roadmap.` };
    if (s.status !== "ready") return { status: 409, code: "SOURCES_NOT_READY", error: `"${s.title}" is not ready yet.` };
  }

  if (mode === "syllabus") {
    const { data: itemRows } = await admin
      .from("syllabus_items")
      .select("id, source_id, parent_id, ordinal, code, title, details, weight")
      .eq("user_id", userId)
      .in("source_id", ids)
      .order("ordinal", { ascending: true })
      .limit(400);
    const ordered = ids.flatMap((id) => (itemRows ?? []).filter((r) => r.source_id === id)) as SyllabusRow[];
    if (!ordered.length) return { status: 400, code: "SYLLABUS_NOT_CONFIRMED", error: "Review and confirm your syllabus first." };
    return { mode, sources, items: syllabusPlanItems(ordered) };
  }

  const limits = SOURCE_TIER_LIMITS[tier];
  if (!limits.materials) {
    return { status: 402, code: "MATERIALS_NEED_TIER", error: "Learning from your own materials needs a Sprint, Mastery or Deep Dive roadmap." };
  }
  if (sources.length > limits.maxFiles) {
    return { status: 402, code: "MATERIALS_OVER_TIER", error: `This tier takes up to ${limits.maxFiles} files. Remove some, or choose a bigger tier.` };
  }
  const pages = sources.reduce((n, s) => n + s.page_count, 0);
  if (pages > limits.maxPages) {
    return { status: 402, code: "MATERIALS_OVER_TIER", error: `These files have ${pages} pages; this tier covers up to ${limits.maxPages}. Choose a bigger tier or fewer files.` };
  }
  const { data: chunkRows } = await admin
    .from("source_chunks")
    .select("id, source_id, ordinal")
    .eq("user_id", userId)
    .in("source_id", ids)
    .eq("flagged", false)
    .order("ordinal", { ascending: true })
    .limit(20000);
  const idByKey = new Map((chunkRows ?? []).map((c) => [`${c.source_id}:${c.ordinal}`, String(c.id)]));
  const outline = sources.flatMap((s) =>
    (Array.isArray(s.outline) ? s.outline : []).flatMap((o) => {
      const id = idByKey.get(`${s.id}:${String(o.ref).slice(1)}`);
      return id ? [{ id, sourceTitle: s.title, heading: o.heading, gist: o.gist, pages: o.pages, tokens: o.tokens }] : [];
    })
  );
  if (!outline.length) return { status: 422, code: "SOURCES_EMPTY", error: "No readable text was found in these files." };
  return { mode, sources, items: materialPlanItems(outline) };
}

export const isSourcesError = (v: unknown): v is RoadmapSourcesError => Boolean(v && typeof v === "object" && "code" in v && "status" in v);
