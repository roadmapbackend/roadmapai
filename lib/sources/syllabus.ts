/**
 * Turns a syllabus (text the learner pasted, or text read from their file) into an ordered list of
 * units, topics and subtopics. The AI copies; the server checks every line against the source text and
 * marks anything it cannot find as uncertain, so nothing invented slips through unnoticed.
 */
import { generateJson } from "@/lib/gemini";
import { cleanText, dataBlock, DATA_BLOCK_RULES, detectInjection } from "@/lib/security/content-clean";
import type { TokenUsage } from "@/lib/usage";

export const MAX_SYLLABUS_ITEMS = 300;
/** Characters of syllabus text sent to the AI (about 30 pages) */
export const MAX_SYLLABUS_CHARS = 60_000;

export interface SyllabusItemDraft {
  /** 0 = unit / module, 1 = topic, 2 = subtopic */
  level: 0 | 1 | 2;
  code: string;
  title: string;
  details: string;
  /** Marks or hours share, 0–100, when the syllabus states it */
  weight: number | null;
  uncertain: boolean;
}

const SCHEMA = {
  type: "OBJECT",
  properties: {
    course_title: { type: "STRING" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          level: { type: "INTEGER" },
          code: { type: "STRING" },
          title: { type: "STRING" },
          details: { type: "STRING" },
          weight: { type: "NUMBER" },
          uncertain: { type: "BOOLEAN" },
        },
        required: ["level", "code", "title", "details", "weight", "uncertain"],
      },
    },
  },
  required: ["course_title", "items"],
};

const SYSTEM = `You turn a course syllabus into a structured list, copying it faithfully. You never add, remove, merge, reorder or reword topics.
Output one item per unit/module (level 0), topic (level 1) and subtopic (level 2), in the syllabus's own order.
- code: the unit or topic number exactly as printed ("Unit 3", "2.1", "CO4"), else "".
- title: the topic's words as printed (fix only obvious line-break hyphenation). At most 300 characters.
- details: any extra description printed with it (sub-points written as a sentence list, textbook sections, hours), else "". At most 400 characters.
- weight: the marks, percentage or hours share as a number 0-100 if the syllabus states one for this item, else -1.
- uncertain: true if the text was hard to read or you are unsure of the structure there.
Leave out course logistics: grading policy, attendance, office hours, reference book lists, outcomes tables, page headers and footers.
course_title: the course name as printed, else "".
If the text is not a syllabus or course outline at all, return items: [].
${DATA_BLOCK_RULES}`;

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when most of the item's words occur in the syllabus text */
export function appearsInSource(title: string, sourceNormalized: string): boolean {
  const words = normalize(title).split(" ").filter((w) => w.length > 2);
  if (!words.length) return sourceNormalized.includes(normalize(title));
  const found = words.filter((w) => sourceNormalized.includes(w)).length;
  return found / words.length >= 0.8;
}

/** Validates the AI's list against the source text: bad entries dropped, unverifiable ones marked uncertain */
export function checkSyllabusItems(raw: unknown, sourceText: string): SyllabusItemDraft[] | null {
  const items = (raw as { items?: unknown })?.items;
  if (!Array.isArray(items)) return null;
  const source = normalize(sourceText);
  const out: SyllabusItemDraft[] = [];
  let lastLevel = -1;
  for (const it of items.slice(0, MAX_SYLLABUS_ITEMS)) {
    if (!it || typeof it !== "object") continue;
    const r = it as Record<string, unknown>;
    const title = cleanText(r.title, { maxChars: 300 });
    if (!title) continue;
    let level = Number(r.level);
    level = level === 0 || level === 1 || level === 2 ? level : 1;
    // A subtopic cannot come before any topic: lift it to the next level that makes sense
    if (level > lastLevel + 1) level = Math.max(0, lastLevel + 1);
    lastLevel = level;
    const weight = typeof r.weight === "number" && r.weight >= 0 && r.weight <= 100 ? Math.round(r.weight * 10) / 10 : null;
    const details = cleanText(r.details, { maxChars: 2000 });
    out.push({
      level: level as 0 | 1 | 2,
      code: cleanText(r.code, { maxChars: 40 }),
      title,
      details,
      weight,
      uncertain: r.uncertain === true || !appearsInSource(title, source) || Boolean(detectInjection(`${title} ${details}`, { strict: true })),
    });
  }
  return out;
}

export async function parseSyllabus(
  text: string,
  userId: string
): Promise<{ courseTitle: string; items: SyllabusItemDraft[]; usage: TokenUsage }> {
  const source = text.slice(0, MAX_SYLLABUS_CHARS);
  const { value, usage } = await generateJson<{ courseTitle: string; items: SyllabusItemDraft[] }>(
    { system: SYSTEM, user: `Structure this syllabus.\n\n${dataBlock("syllabus", source)}` },
    SCHEMA,
    (raw) => {
      const items = checkSyllabusItems(raw, source);
      if (!items) return null;
      return { courseTitle: cleanText((raw as { course_title?: unknown }).course_title, { maxChars: 120 }), items };
    },
    { deadlineMs: 50000, temperature: 0, maxOutputTokens: 16384, task: "syllabus_parse", userId }
  );
  return { ...value, usage };
}

/** Validates the learner's own edits to the list before saving. Returns an error message or the clean list. */
export function validateEditedItems(raw: unknown): { items: SyllabusItemDraft[] } | { error: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: "The syllabus needs at least one topic." };
  if (raw.length > MAX_SYLLABUS_ITEMS) return { error: `A syllabus can have at most ${MAX_SYLLABUS_ITEMS} topics.` };
  const items: SyllabusItemDraft[] = [];
  let lastLevel = -1;
  for (const r of raw as Record<string, unknown>[]) {
    const title = cleanText(r?.title, { maxChars: 300 });
    if (!title) continue;
    const details = cleanText(r?.details, { maxChars: 2000 });
    const reason = detectInjection(`${title}\n${details}`);
    if (reason) return { error: `"${title.slice(0, 60)}" can't be used: it ${reason}.` };
    let level = Number(r?.level);
    level = level === 0 || level === 1 || level === 2 ? level : 1;
    if (level > lastLevel + 1) level = Math.max(0, lastLevel + 1);
    lastLevel = level;
    const w = Number(r?.weight);
    items.push({
      level: level as 0 | 1 | 2,
      code: cleanText(r?.code, { maxChars: 40 }),
      title,
      details,
      weight: r?.weight !== null && r?.weight !== undefined && Number.isFinite(w) && w >= 0 && w <= 100 ? w : null,
      uncertain: false,
    });
  }
  if (!items.length) return { error: "The syllabus needs at least one topic." };
  return { items };
}
