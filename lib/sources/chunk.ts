/**
 * Splits extracted text into pieces of roughly 600–900 tokens that keep their heading and page,
 * flags pieces that try to instruct the AI, and builds the short outline the planner reads.
 */
import { cleanText, detectInjection } from "@/lib/security/content-clean";
import type { ExtractedBlock, OutlineEntry, SourceChunk, SourceRef } from "./types";

export const CHUNK_TARGET_TOKENS = 750;
export const CHUNK_MAX_TOKENS = 900;
const CHUNK_MIN_TOKENS = 250;
const MAX_CHUNK_CHARS = 7900; // database limit is 8000

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function refNumber(ref: SourceRef): number | null {
  return ref.page ?? ref.slide ?? ref.section ?? null;
}

/** Splits an over-long passage at paragraph, then sentence, then word boundaries */
function splitLong(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    let cut = window.lastIndexOf("\n\n");
    if (cut < maxChars * 0.5) cut = window.lastIndexOf("\n");
    if (cut < maxChars * 0.5) cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! ")) + 1;
    if (cut < maxChars * 0.5) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = maxChars;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

interface Draft {
  heading: string | null;
  parts: string[];
  tokens: number;
  start: number | null;
  end: number | null;
  suspicious: string | null;
}

/** Cleans, splits and flags. Ordinals start at startOrdinal so a long file can be read in several passes. */
export function chunkBlocks(blocks: ExtractedBlock[], startOrdinal = 0): SourceChunk[] {
  const chunks: SourceChunk[] = [];
  let draft: Draft | null = null;
  let currentHeading: string | null = null;
  const maxChars = Math.min(CHUNK_MAX_TOKENS * 4, MAX_CHUNK_CHARS);

  const flush = () => {
    if (!draft || !draft.parts.length) {
      draft = null;
      return;
    }
    const content = draft.parts.join("\n\n").slice(0, MAX_CHUNK_CHARS);
    const injection = detectInjection(`${draft.heading ?? ""}\n${content}`, { strict: true });
    const reason = draft.suspicious ?? injection;
    chunks.push({
      ordinal: startOrdinal + chunks.length,
      pageStart: draft.start,
      pageEnd: draft.end,
      heading: draft.heading ? draft.heading.slice(0, 300) : null,
      content,
      tokenEstimate: estimateTokens(content),
      flagged: Boolean(reason),
      flagReason: reason ? reason.slice(0, 120) : null,
    });
    draft = null;
  };

  for (const block of blocks) {
    const heading = block.heading ? cleanText(block.heading, { maxChars: 300 }) : null;
    const text = cleanText(block.text, { collapseSpace: true });
    const at = refNumber(block.ref);
    if (heading) {
      // A new heading starts a new piece once the current one has some substance
      if (draft && (draft as Draft).tokens >= CHUNK_MIN_TOKENS) flush();
      currentHeading = heading;
    }
    if (!text && !heading) continue;
    // Quarantined text never shares a piece with clean text
    if (draft && Boolean((draft as Draft).suspicious) !== Boolean(block.suspicious)) flush();

    const body = text || "";
    const pieces = body ? splitLong(body, maxChars) : [];
    if (!pieces.length && heading) pieces.push("");
    for (const piece of pieces) {
      const tokens = estimateTokens(piece);
      if (draft && (draft as Draft).tokens + tokens > CHUNK_MAX_TOKENS) flush();
      if (!draft) draft = { heading: currentHeading, parts: [], tokens: 0, start: at, end: at, suspicious: block.suspicious ?? null };
      const d = draft as Draft;
      if (heading && piece === pieces[0] && d.heading !== heading && d.parts.length) d.parts.push(heading);
      if (piece) d.parts.push(piece);
      d.tokens += tokens;
      d.end = at ?? d.end;
      if (d.start === null) d.start = at;
      if (d.tokens >= CHUNK_TARGET_TOKENS) flush();
    }
  }
  flush();
  return chunks.filter((c) => c.content.trim());
}

/** First sentence, trimmed to a short gist */
function gist(text: string): string {
  const firstLine = text.split("\n").find((l) => l.trim().length > 20) ?? text;
  const sentence = firstLine.match(/^.{20,}?[.!?](\s|$)/)?.[0] ?? firstLine;
  return sentence.trim().slice(0, 140);
}

/** Compact map of the material for the planner: one line per clean piece */
export function buildOutline(chunks: SourceChunk[]): OutlineEntry[] {
  return chunks
    .filter((c) => !c.flagged)
    .map((c) => ({
      ref: `c${c.ordinal}`,
      heading: c.heading,
      gist: gist(c.content),
      pages: c.pageStart === null ? null : c.pageEnd && c.pageEnd !== c.pageStart ? `${c.pageStart}-${c.pageEnd}` : String(c.pageStart),
      tokens: c.tokenEstimate,
    }));
}
