/**
 * Planning a roadmap from a syllabus or from the learner's materials.
 * - Items (syllabus lines or pieces of material) get short refs ("s3", "c12") for prompts; the server maps them back.
 * - Items are shared out over the planner's day windows in order, so each call sees only its own share.
 * - Coverage is checked on the server: every syllabus topic must be taught, and nothing the AI cites may be invented.
 */
import { dataBlock } from "@/lib/security/content-clean";

export interface PlanItem {
  /** Short ref used in prompts */
  ref: string;
  /** Database ids it stands for (several when small pieces of material are bundled) */
  ids: string[];
  /** One prompt line describing it */
  line: string;
  /** Short display title, for plans built without the AI */
  title: string;
  /** Words used to match it to a topic when the AI missed it */
  matchText: string;
  /** Relative amount of study it needs */
  size: number;
  /** Must be covered by some topic */
  required: boolean;
}

export interface SyllabusRow {
  id: string;
  parent_id: string | null;
  ordinal: number;
  code: string;
  title: string;
  details: string;
  weight: number | null;
}

/** Syllabus rows (in order) as plan items: leaves are required; units with topics under them are headers only */
export function syllabusPlanItems(rows: SyllabusRow[]): PlanItem[] {
  const hasChildren = new Set(rows.map((r) => r.parent_id).filter(Boolean) as string[]);
  const level = new Map<string, number>();
  const anyWeights = rows.some((r) => r.weight !== null && r.weight > 0);
  return rows.map((r, i) => {
    const l = r.parent_id ? Math.min(2, (level.get(r.parent_id) ?? 0) + 1) : 0;
    level.set(r.id, l);
    const leaf = !hasChildren.has(r.id);
    const weight = r.weight !== null && r.weight > 0 ? ` (weight ${r.weight})` : "";
    const details = r.details ? ` — ${r.details.slice(0, 160)}` : "";
    return {
      ref: `s${i + 1}`,
      ids: [r.id],
      line: `${"  ".repeat(l)}s${i + 1}: ${r.code ? `${r.code} ` : ""}${r.title}${weight}${details}`,
      title: r.title,
      matchText: `${r.title} ${r.details}`,
      size: anyWeights ? Math.max(0.5, r.weight ?? 1) : 1,
      required: leaf,
    };
  });
}

export interface OutlineChunkRow {
  id: string;
  sourceTitle: string;
  heading: string | null;
  gist: string;
  pages: string | null;
  tokens: number;
}

/** Most lines of material the planner is shown; longer materials are bundled into runs of pieces */
export const MAX_MATERIAL_PLAN_ITEMS = 400;

/** Pieces of material (in reading order) as plan items, bundling neighbours when there are very many */
export function materialPlanItems(rows: OutlineChunkRow[]): PlanItem[] {
  const per = Math.max(1, Math.ceil(rows.length / MAX_MATERIAL_PLAN_ITEMS));
  const out: PlanItem[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const group = rows.slice(i, i + per).filter((r, j, g) => j === 0 || r.sourceTitle === g[0].sourceTitle);
    const first = group[0];
    const last = group[group.length - 1];
    const n = out.length + 1;
    const pages = first.pages && last.pages && group.length > 1 ? `${first.pages.split("-")[0]}-${last.pages.split("-").pop()}` : first.pages;
    const headings = [...new Set(group.map((g) => g.heading).filter(Boolean))].slice(0, 3).join("; ");
    out.push({
      ref: `c${n}`,
      ids: group.map((g) => g.id),
      line: `c${n}: [${first.sourceTitle.slice(0, 40)}${pages ? `, p.${pages}` : ""}] ${headings ? `${headings} — ` : ""}${first.gist}`,
      title: (first.heading || first.gist || first.sourceTitle).slice(0, 120),
      matchText: `${headings} ${group.map((g) => g.gist).join(" ")}`,
      size: Math.max(1, group.reduce((t, g) => t + g.tokens, 0)),
      required: true,
    });
    // Pieces from a different file that fell in this run start the next run
    i -= per - group.length;
  }
  return out;
}

/** Shares items over day windows in order, in proportion to each window's length */
export function allocateToWindows(items: PlanItem[], windows: { start: number; end: number }[]): PlanItem[][] {
  const totalDays = windows.reduce((n, w) => n + (w.end - w.start + 1), 0);
  const totalSize = items.reduce((n, it) => n + (it.required ? it.size : 0), 0) || 1;
  const out: PlanItem[][] = windows.map(() => []);
  let w = 0;
  let daysSoFar = windows[0].end - windows[0].start + 1;
  let sizeSoFar = 0;
  for (const it of items) {
    // Move on once this window has its share (headers stay with the items that follow them)
    while (w < windows.length - 1 && it.required && sizeSoFar >= (daysSoFar / totalDays) * totalSize) {
      w++;
      daysSoFar += windows[w].end - windows[w].start + 1;
    }
    out[w].push(it);
    if (it.required) sizeSoFar += it.size;
  }
  // A header that ended up last in a window belongs with the next window's items
  for (let i = 0; i < out.length - 1; i++) {
    while (out[i].length && !out[i][out[i].length - 1].required) out[i + 1].unshift(out[i].pop()!);
  }
  return out;
}

export type SourceModePlan = "syllabus" | "materials";

export function modeRules(mode: SourceModePlan): string {
  if (mode === "syllabus") {
    return `SYLLABUS MODE (overrides goal fidelity and pacing rules where they conflict):
- The learner is studying a fixed syllabus, given as a data block of numbered lines (s1, s2, ...). Teach exactly that syllabus.
- Every topic has refs: the s-numbers of the syllabus lines it teaches (1 to 4, most specific lines first). Cover EVERY line listed for this window at least once, in syllabus order unless a prerequisite must come first.
- Topic titles use the syllabus's own wording. Never add topics outside the syllabus, except brief prerequisite reviews (at most 1 in 10 topics) whose title starts "Review:" and whose refs is [].
- Give heavier-weighted lines more time. Use skill_level only for depth.`;
  }
  return `MATERIALS MODE (overrides goal fidelity and pacing rules where they conflict):
- The learner wants to study their own materials, given as a data block of numbered pieces (c1, c2, ...) with headings and gists. Teach from those materials.
- Every topic has refs: the c-numbers of the pieces it teaches from (1 to 6), so lessons can quote them. Cover EVERY piece listed for this window, following the materials' order.
- Topics follow what the materials actually cover. Add a short bridging topic (refs []) only where a missing prerequisite makes the material hard to follow, at most 1 in 10 topics.`;
}

/** The window's share, as a data block for the planner */
export function windowItemsBlock(mode: SourceModePlan, items: PlanItem[]): string {
  return dataBlock(mode === "syllabus" ? "syllabus lines for these days" : "material pieces for these days", items.map((i) => i.line).join("\n"));
}

export interface TopicWithRefs {
  title: string;
  description: string;
  refs: string[];
}

/** Keeps only refs that were offered for this window, at most max per topic */
export function cleanRefs(raw: unknown, allowed: Set<string>, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    const ref = typeof r === "string" ? r.trim().toLowerCase() : "";
    if (allowed.has(ref) && !out.includes(ref)) out.push(ref);
    if (out.length >= max) break;
  }
  return out;
}

export function missingRefs(topics: TopicWithRefs[], items: PlanItem[]): string[] {
  const covered = new Set(topics.flatMap((t) => t.refs));
  return items.filter((i) => i.required && !covered.has(i.ref)).map((i) => i.ref);
}

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 3)
  );

/**
 * Gives every missed item to the topic it fits best (shared words), else to the topic that teaches
 * its nearest earlier item, else the last topic. Topics with no refs beyond the allowed share of
 * reviews are anchored to their neighbour's refs.
 */
export function assignMissing(topics: TopicWithRefs[], items: PlanItem[], missing: string[], reviewShare = 0.1): void {
  if (!topics.length) return;
  const order = new Map(items.map((it, i) => [it.ref, i]));
  for (const ref of missing) {
    const item = items[order.get(ref) ?? -1];
    if (!item) continue;
    const want = words(item.matchText);
    let best = -1;
    let bestScore = 0;
    topics.forEach((t, i) => {
      const have = words(`${t.title} ${t.description}`);
      let score = 0;
      for (const w of want) if (have.has(w)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best === -1) {
      const pos = order.get(ref) ?? 0;
      let nearest = -1;
      let nearestPos = -1;
      topics.forEach((t, i) => {
        for (const r of t.refs) {
          const p = order.get(r) ?? -1;
          if (p < pos && p > nearestPos) {
            nearestPos = p;
            nearest = i;
          }
        }
      });
      best = nearest === -1 ? topics.length - 1 : nearest;
    }
    topics[best].refs.push(ref);
  }
  const allowedEmpty = Math.floor(topics.length * reviewShare);
  let empty = 0;
  topics.forEach((t, i) => {
    if (t.refs.length) return;
    empty++;
    if (empty <= allowedEmpty) return;
    const neighbour = topics[i - 1]?.refs.length ? topics[i - 1] : topics.slice(i + 1).find((x) => x.refs.length);
    if (neighbour) t.refs.push(neighbour.refs[neighbour.refs.length - 1]);
  });
}

export interface FallbackTopic {
  title: string;
  description: string;
  refs: string[];
}

/**
 * A plan built straight from the items when the AI planner is unavailable: items in order,
 * grouped into topics and shared evenly over the days. Keeps the roadmap on the learner's syllabus or materials.
 */
export function fallbackPlanFromItems(items: PlanItem[], totalDays: number, topicsPerDay: number): FallbackTopic[][] {
  const required = items.filter((i) => i.required);
  const topicCount = Math.max(totalDays, Math.min(totalDays * topicsPerDay, required.length));
  const groups: PlanItem[][] = Array.from({ length: topicCount }, () => []);
  required.forEach((it, i) => groups[Math.min(topicCount - 1, Math.floor((i * topicCount) / Math.max(1, required.length)))].push(it));
  const topics: FallbackTopic[] = groups.map((g, i) => {
    if (!g.length) {
      const prev = required[Math.min(required.length - 1, Math.floor((i * required.length) / topicCount))];
      return { title: `Practice and review: ${prev?.title ?? "earlier topics"}`.slice(0, 140), description: "Revise and practise what came before.", refs: prev ? [prev.ref] : [] };
    }
    return {
      title: g[0].title.slice(0, 140),
      description: g.length > 1 ? `Covers: ${g.map((x) => x.title).join("; ")}`.slice(0, 400) : g[0].title.slice(0, 400),
      refs: g.map((x) => x.ref),
    };
  });
  const days: FallbackTopic[][] = Array.from({ length: totalDays }, () => []);
  topics.forEach((t, i) => days[Math.min(totalDays - 1, Math.floor((i * totalDays) / topics.length))].push(t));
  return days;
}
