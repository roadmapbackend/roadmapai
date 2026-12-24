import { NextRequest } from "next/server";
import { recordServerTokenUsage } from "@/lib/server-auth";
import { getOwnedSource, processStep, publicSource, SYLLABUS_VISION_DAILY_TOKENS, syllabusVisionSpentToday } from "@/lib/sources/server";
import { json, requireSourceModes, sourceAuth } from "@/lib/sources/route-auth";
import { VISION_PAGES_PER_CALL, VISION_TOKENS_PER_PAGE } from "@/lib/sources/vision";

export const maxDuration = 60;

/**
 * Reads one more step of a source. The browser calls this until status is "ready" or "failed".
 * Scanned pages of study material are read only once the material belongs to a roadmap,
 * and only while that roadmap's AI budget covers it.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await sourceAuth(req, "source_process");
  if (!auth.ok) return auth.response;
  const { admin, user, supabase } = auth;

  const source = await getOwnedSource(admin, user.id, id);
  if (!source) return json({ error: "File not found." }, 404);
  // Files already in a roadmap were paid for with it; loose files need a pass to be read
  if (!source.roadmap_id) {
    const locked = await requireSourceModes(admin, user.id);
    if (locked) return locked;
  }

  let allowVision = source.kind === "syllabus";
  let budgetNote: string | null = null;
  if (allowVision && source.vision_pages.length) {
    // Syllabus photos are read before any roadmap pays: a daily allowance per account
    if ((await syllabusVisionSpentToday(admin, user.id)) >= SYLLABUS_VISION_DAILY_TOKENS) {
      allowVision = false;
      budgetNote = "You've had a lot of syllabus pages read today. Paste the syllabus as text, or try again tomorrow.";
    }
  }
  if (source.kind === "material" && source.roadmap_id && source.vision_pages.length) {
    const { data: rm } = await supabase
      .from("roadmaps")
      .select("tokens_used, token_budget")
      .eq("id", source.roadmap_id)
      .eq("user_id", user.id)
      .maybeSingle();
    const needed = VISION_TOKENS_PER_PAGE * Math.min(VISION_PAGES_PER_CALL, source.vision_pages.length);
    if (rm && Number(rm.tokens_used ?? 0) + needed <= Number(rm.token_budget ?? 0)) allowVision = true;
    else budgetNote = "This roadmap's AI budget is used up, so the remaining scanned pages were not read.";
  }

  const { source: next, usage } = await processStep(admin, source, { allowVision });
  if (usage) {
    // Syllabus photos are read before any roadmap exists: charged to the account, not a roadmap
    await recordServerTokenUsage(supabase, user.id, usage, "source_vision", source.kind === "material" ? source.roadmap_id : null);
  }
  const view = publicSource(next);
  if (budgetNote) view.notes = [...view.notes, budgetNote];
  const done = next.status === "failed" || (next.status === "ready" && (!next.vision_pages.length || !allowVision));
  return json({ source: view, done });
}
