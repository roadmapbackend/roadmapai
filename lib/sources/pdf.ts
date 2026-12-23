/**
 * Text from PDFs, page by page.
 * - Scripting in pdf.js is off (isEvalSupported: false), and encrypted files are refused.
 * - Tiny text and text placed outside the page are dropped.
 * - Invisible text (render modes 3 and 7) on a page that is not a scan marks the page suspicious,
 *   so its pieces are kept out of lessons. On scans the invisible layer is the OCR text, and is used.
 * - Pages with no text that are mostly images are listed for the AI to read as pictures.
 */
import { SourceFileError } from "./detect";
import type { ExtractedBlock, ExtractResult } from "./types";

const MIN_FONT_SIZE = 4;
/** Fewer visible characters than this on a mostly-image page: treat as a scan */
const SCAN_TEXT_CHARS = 40;

type Unpdf = typeof import("unpdf");
let unpdfPromise: Promise<Unpdf> | null = null;

/** unpdf with the pdf.js build that runs on Node 20 */
function loadUnpdf(): Promise<Unpdf> {
  unpdfPromise ??= (async () => {
    const mod = await import("unpdf");
    mod.definePDFJSModule(() => import("pdfjs-dist/legacy/build/pdf.mjs"));
    return mod;
  })();
  return unpdfPromise;
}

export interface PdfRange {
  /** First page to read, 1-based */
  from: number;
  /** Last page to read, inclusive */
  to: number;
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const { getDocumentProxy, getMeta } = await loadUnpdf();
  const doc = await openPdf(getDocumentProxy, bytes);
  try {
    const { info } = await getMeta(doc);
    if (info.EncryptFilterName) throw new SourceFileError("This PDF is encrypted. Save an unprotected copy and upload that.");
    return doc.numPages;
  } finally {
    await doc.destroy();
  }
}

async function openPdf(getDocumentProxy: Unpdf["getDocumentProxy"], bytes: Uint8Array) {
  try {
    // pdf.js takes ownership of the buffer: hand it a copy
    // isEvalSupported: false stops pdf.js compiling code from font data (the 2024 font-injection hole)
    const options = { isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 };
    const doc = await getDocumentProxy(new Uint8Array(bytes), options as Parameters<Unpdf["getDocumentProxy"]>[1]);
    return doc as typeof doc & { destroy(): Promise<void> };
  } catch (err) {
    if ((err as { name?: string })?.name === "PasswordException") {
      throw new SourceFileError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new SourceFileError("This PDF is damaged or could not be opened.");
  }
}

/** Reads the pages in range; call again with the next range for long files */
export async function extractPdf(bytes: Uint8Array, range?: PdfRange): Promise<ExtractResult> {
  const { getDocumentProxy, getMeta, inspectPages, extractTextItems } = await loadUnpdf();
  const doc = await openPdf(getDocumentProxy, bytes);
  try {
    const { info } = await getMeta(doc);
    if (info.EncryptFilterName) throw new SourceFileError("This PDF is encrypted. Save an unprotected copy and upload that.");
    const pageCount = doc.numPages;
    const from = Math.max(1, range?.from ?? 1);
    const to = Math.min(pageCount, range?.to ?? pageCount);
    const pages = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
    if (!pages.length) return { inputType: "pdf", pageCount, blocks: [], visionPages: [], warnings: [], hiddenText: false };

    const inspection = await inspectPages(doc, { pages });
    const items = await extractTextItems(doc, { pages });

    const blocks: ExtractedBlock[] = [];
    const visionPages: number[] = [];
    let hiddenPages = 0;
    let droppedTiny = false;

    for (let i = 0; i < pages.length; i++) {
      const pageNo = pages[i];
      const page = await doc.getPage(pageNo);
      const [x0, y0, x1, y1] = page.view;
      const info = inspection.pages[i];
      const pageItems = items.items[i] ?? [];

      const visible = pageItems.filter((it) => {
        if (!it.str) return it.hasEOL;
        if (it.fontSize < MIN_FONT_SIZE) {
          droppedTiny = true;
          return false;
        }
        const inside = it.x >= x0 - 2 && it.x <= x1 + 2 && it.y >= y0 - 2 && it.y <= y1 + 2;
        if (!inside) droppedTiny = true;
        return inside;
      });

      const visibleChars = info.textLength - info.invisibleTextLength;
      const isScan = info.imageCoverage >= 0.5;
      if (visibleChars < SCAN_TEXT_CHARS && isScan && info.invisibleTextLength < SCAN_TEXT_CHARS) {
        visionPages.push(pageNo);
        continue;
      }
      let suspicious: string | undefined;
      if (!isScan && info.invisibleTextLength > 10) {
        hiddenPages++;
        suspicious = "page contains invisible text";
      }

      const { heading, text } = linesFromItems(visible);
      if (text || heading) blocks.push({ ref: { page: pageNo }, heading, text, suspicious });
      page.cleanup();
    }

    const warnings: string[] = [];
    if (hiddenPages) warnings.push(`${hiddenPages} page${hiddenPages === 1 ? " has" : "s have"} invisible text and will not be used in lessons.`);
    if (droppedTiny) warnings.push("Some tiny or off-page text was left out.");
    return { inputType: "pdf", pageCount, blocks, visionPages, warnings, hiddenText: hiddenPages > 0 };
  } finally {
    await doc.destroy();
  }
}

interface Item {
  str: string;
  y: number;
  fontSize: number;
  hasEOL: boolean;
}

/** Joins text items into lines; a short line in clearly larger type at the top becomes the page heading */
export function linesFromItems(items: Item[]): { heading?: string; text: string } {
  const lines: { text: string; size: number }[] = [];
  let cur = "";
  let curSize = 0;
  let lastY: number | null = null;
  const push = () => {
    const t = cur.replace(/\s+/g, " ").trim();
    if (t) lines.push({ text: t, size: curSize });
    cur = "";
    curSize = 0;
  };
  for (const it of items) {
    if (lastY !== null && it.str && Math.abs(it.y - lastY) > Math.max(2, it.fontSize * 0.6)) push();
    if (it.str) {
      cur += (cur && !cur.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
      curSize = Math.max(curSize, it.fontSize);
      lastY = it.y;
    }
    if (it.hasEOL) push();
  }
  push();
  if (!lines.length) return { text: "" };

  const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
  const median = sizes[Math.floor((sizes.length - 1) / 2)];
  let heading: string | undefined;
  const first = lines.findIndex((l) => l.size >= median * 1.25 && l.text.length <= 120);
  if (first !== -1 && first <= 2 && lines.length > 1) {
    heading = lines[first].text;
    lines.splice(first, 1);
  }
  return { heading, text: lines.map((l) => l.text).join("\n") };
}
