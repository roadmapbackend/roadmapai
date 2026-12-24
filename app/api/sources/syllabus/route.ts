import { NextRequest } from "next/server";
import { cleanDeep } from "@/lib/security/content-clean";
import { recordServerTokenUsage } from "@/lib/server-auth";
import { getOwnedSource, isUuid, saveSyllabusItems, type SourceRow } from "@/lib/sources/server";
import { json, requireSourceModes, sourceAuth } from "@/lib/sources/route-auth";
import { MAX_SYLLABUS_CHARS, parseSyllabus, validateEditedItems } from "@/lib/sources/syllabus";
import { MAX_SYLLABUS_IMAGES } from "@/lib/sources/limits";

export const maxDuration = 60;

type ItemRow = { id: string; parent_id: string | null; ordinal: number; code: string; title: string; details: string; weight: number | null; uncertain: boolean };

/** Items with their nesting level, for the review screen */
function withLevels(rows: ItemRow[]) {
  const level = new Map<string, number>();
  return rows.map((r) => {
    const l = r.parent_id ? Math.min(2, (level.get(r.parent_id) ?? 0) + 1) : 0;
    level.set(r.id, l);
    return { id: r.id, level: l, code: r.code, title: r.title, details: r.details, weight: r.weight, uncertain: r.uncertain };
  });
}

async function loadSyllabusSources(admin: SourceAdmin, userId: string, ids: unknown): Promise<SourceRow[] | string> {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_SYLLABUS_IMAGES) return "Choose the syllabus files to read.";
  if (!ids.every(isUuid) || new Set(ids).size !== ids.length) return "Invalid request.";
  const sources: SourceRow[] = [];
  for (const id of ids) {
    const s = await getOwnedSource(admin, userId, id);
    if (!s || s.kind !== "syllabus") return "Syllabus file not found.";
    if (s.roadmap_id) return "This syllabus is already part of a roadmap.";
    if (s.status !== "ready") return "The syllabus is still being read. Try again in a moment.";
    if (s.vision_pages.length) return "Some syllabus pages could not be read today. Paste the syllabus as text instead.";
    sources.push(s);
  }
  return sources;
}
type SourceAdmin = Parameters<typeof getOwnedSource>[0];

/** Structures the syllabus with the AI: copies its units and topics in order, flags lines it is unsure of */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = cleanDeep(await req.json());
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const auth = await sourceAuth(req, "syllabus_parse");
  if (!auth.ok) return auth.response;
  const { admin, user, supabase } = auth;
  const locked = await requireSourceModes(admin, user.id);
  if (locked) return locked;

  const sources = await loadSyllabusSources(admin, user.id, body.sourceIds);
  if (typeof sources === "string") return json({ error: sources }, 400);

  // Clean pieces only, in file order then reading order
  let text = "";
  for (const s of sources) {
    const { data } = await admin
      .from("source_chunks")
      .select("heading, content")
      .eq("source_id", s.id)
      .eq("user_id", user.id)
      .eq("flagged", false)
      .order("ordinal", { ascending: true })
      .limit(400);
    for (const c of data ?? []) text += `${c.heading ? `${c.heading}\n` : ""}${c.content}\n\n`;
    if (text.length > MAX_SYLLABUS_CHARS) break;
  }
  if (text.trim().length < 20) return json({ error: "No readable syllabus text was found in these files." }, 422);

  try {
    const { courseTitle, items, usage } = await parseSyllabus(text, user.id);
    await recordServerTokenUsage(supabase, user.id, usage, "syllabus_parse", null);
    if (!items.length) return json({ error: "This doesn't look like a syllabus. Check the file, or paste the units and topics." }, 422);
    const saved = await saveSyllabusItems(admin, sources[0], items);
    return json({
      primarySourceId: sources[0].id,
      courseTitle,
      items: saved.map((r) => ({ id: r.id, level: r.level, code: r.code, title: r.title, details: r.details, weight: r.weight, uncertain: r.uncertain })),
    });
  } catch (err) {
    console.error("[syllabus] parse failed:", err);
    return json({ error: "Reading the syllabus failed. Try again in a minute." }, 502);
  }
}

/** Saves the learner's reviewed and edited list (this is what the roadmap will follow) */
export async function PUT(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = cleanDeep(await req.json());
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const auth = await sourceAuth(req, "source_upload");
  if (!auth.ok) return auth.response;
  const { admin, user } = auth;
  const locked = await requireSourceModes(admin, user.id);
  if (locked) return locked;

  const source = isUuid(body.sourceId) ? await getOwnedSource(admin, user.id, body.sourceId) : null;
  if (!source || source.kind !== "syllabus") return json({ error: "Syllabus not found." }, 404);
  if (source.roadmap_id) return json({ error: "This syllabus is already part of a roadmap." }, 409);
  const checked = validateEditedItems(body.items);
  if ("error" in checked) return json({ error: checked.error }, 400);
  const saved = await saveSyllabusItems(admin, source, checked.items);
  return json({ items: saved.map((r) => ({ id: r.id, level: r.level, code: r.code, title: r.title, details: r.details, weight: r.weight, uncertain: r.uncertain })) });
}

/** The saved list, e.g. after a page reload */
export async function GET(req: NextRequest) {
  const auth = await sourceAuth(req, "source_view");
  if (!auth.ok) return auth.response;
  const id = req.nextUrl.searchParams.get("sourceId");
  if (!isUuid(id)) return json({ error: "Invalid request." }, 400);
  const { data } = await auth.supabase
    .from("syllabus_items")
    .select("id, parent_id, ordinal, code, title, details, weight, uncertain")
    .eq("source_id", id)
    .order("ordinal", { ascending: true })
    .limit(400);
  return json({ items: withLevels((data ?? []) as ItemRow[]) });
}
