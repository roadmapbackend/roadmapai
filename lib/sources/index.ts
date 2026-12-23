/**
 * Entry point for reading an uploaded file on the server.
 * The bytes decide the type; the name and the browser's MIME type only have to agree with them.
 */
import { readImageInfo, sniffType, SourceFileError } from "./detect";
import { FILE_RULES, MAX_IMAGE_PIXELS, MAX_PAGES_PER_FILE, type SourceInputType } from "./limits";
import { extractDocx, extractPptx, officeKind, openZip } from "./office";
import { extractPdf, pdfPageCount, type PdfRange } from "./pdf";
import type { ExtractedBlock, ExtractResult } from "./types";

export { SourceFileError, sha256Hex, readImageInfo } from "./detect";
export { chunkBlocks, buildOutline, estimateTokens } from "./chunk";
export * from "./limits";
export type * from "./types";

/** Confirms the bytes are the type the learner said, within its size limit. Returns the real type. */
export async function verifyFile(bytes: Uint8Array, claimed: SourceInputType): Promise<SourceInputType> {
  const rule = FILE_RULES[claimed];
  if (bytes.length === 0) throw new SourceFileError("The file is empty.");
  if (bytes.length > rule.maxBytes) {
    throw new SourceFileError(`This file is over the ${Math.round(rule.maxBytes / 1024 / 1024)} MB limit for its type.`);
  }
  const sniffed = sniffType(bytes);
  let actual: SourceInputType | null = null;
  if (sniffed === "zip") {
    const kind = officeKind(await openZip(bytes));
    actual = kind;
  } else {
    actual = sniffed;
  }
  if (!actual) throw new SourceFileError("This file type is not supported. Upload a PDF, PowerPoint, Word, text or image file.");
  if (actual !== claimed) throw new SourceFileError("The file's contents don't match its name. Upload the original file.");
  if (actual === "image") {
    const info = readImageInfo(bytes);
    if (!info || !info.width || !info.height) throw new SourceFileError("This image could not be read.");
    if (info.width * info.height > MAX_IMAGE_PIXELS) throw new SourceFileError("This photo is too large. Use one under 40 megapixels.");
  }
  return actual;
}

/** Pages or slides, cheaply, to check tier limits before any reading */
export async function countPages(bytes: Uint8Array, type: SourceInputType): Promise<number> {
  if (type === "pdf") return pdfPageCount(bytes);
  if (type === "image") return 1;
  if (type === "text") return Math.max(1, Math.ceil(bytes.length / 3000));
  const zip = await openZip(bytes);
  if (type === "pptx") {
    const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/).length;
    return Math.max(1, slides);
  }
  return Math.max(1, Math.ceil(bytes.length / 6000));
}

/** Plain text or markdown: markdown headings become headings, and every ~3000 characters starts a new section */
export function extractPlainText(bytes: Uint8Array): ExtractResult {
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const blocks: ExtractedBlock[] = [];
  let section = 1;
  let heading: string | undefined;
  let lines: string[] = [];
  let chars = 0;
  const flush = () => {
    if (lines.join("").trim() || heading) blocks.push({ ref: { section }, heading, text: lines.join("\n").trim() });
    lines = [];
    chars = 0;
  };
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^#{1,4}\s+(.{1,200})$/);
    if (h) {
      flush();
      section++;
      heading = h[1].trim();
      continue;
    }
    lines.push(line);
    chars += line.length;
    if (chars > 3000 && !line.trim()) {
      flush();
      section++;
    }
  }
  flush();
  return { inputType: "text", pageCount: Math.max(1, section), blocks, visionPages: [], warnings: [], hiddenText: false };
}

/** Reads a verified file. For PDFs pass a page range to spread long files over several requests. */
export async function extractSource(bytes: Uint8Array, type: SourceInputType, range?: PdfRange): Promise<ExtractResult> {
  switch (type) {
    case "pdf":
      return extractPdf(bytes, range ?? { from: 1, to: MAX_PAGES_PER_FILE });
    case "pptx":
      return extractPptx(await openZip(bytes), MAX_PAGES_PER_FILE);
    case "docx":
      return extractDocx(await openZip(bytes));
    case "text":
      return extractPlainText(bytes);
    case "image":
      // Photos are read by the AI, as one page
      return { inputType: "image", pageCount: 1, blocks: [], visionPages: [1], warnings: [], hiddenText: false };
  }
}
