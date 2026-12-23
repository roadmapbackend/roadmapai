/**
 * Text from PowerPoint (.pptx) and Word (.docx) files.
 * - Only the parts that hold visible text are opened; everything else in the ZIP is never decompressed.
 * - ZIP bombs are stopped by entry count, declared sizes, compression ratio and a hard cap while inflating.
 * - Hidden slides, hidden or tiny text, deleted tracked changes, field codes, comments and alt text are left out:
 *   they are places to hide instructions the learner never sees.
 * - XML entity expansion is off and any DOCTYPE is refused.
 */
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import { SourceFileError } from "./detect";
import type { ExtractedBlock, ExtractResult } from "./types";

export const ZIP_LIMITS = {
  maxEntries: 2000,
  maxTotalUncompressed: 100 * 1024 * 1024,
  maxPartBytes: 20 * 1024 * 1024,
  maxRatio: 100,
};

type ZipEntry = JSZip.JSZipObject & { _data?: { compressedSize?: number; uncompressedSize?: number } };

interface ZipStream {
  on(event: "data", cb: (chunk: Uint8Array) => void): ZipStream;
  on(event: "error", cb: (err: Error) => void): ZipStream;
  on(event: "end", cb: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
}

export async function openZip(bytes: Uint8Array): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false });
  } catch {
    throw new SourceFileError("This file is damaged or is not a real Office file.");
  }
  const entries = Object.values(zip.files) as ZipEntry[];
  if (entries.length > ZIP_LIMITS.maxEntries) throw new SourceFileError("This file has too many parts to be a normal document.");
  let total = 0;
  for (const e of entries) {
    if (e.name.includes("..") || e.name.startsWith("/")) throw new SourceFileError("This file has unsafe internal paths.");
    const size = e._data?.uncompressedSize ?? 0;
    const packed = e._data?.compressedSize ?? 0;
    total += size;
    if (size > 1024 * 1024 && packed > 0 && size / packed > ZIP_LIMITS.maxRatio) {
      throw new SourceFileError("This file expands to far more than its size: it was refused as unsafe.");
    }
  }
  if (total > ZIP_LIMITS.maxTotalUncompressed) throw new SourceFileError("This file expands to more than 100 MB and was refused.");
  return zip;
}

/** Reads one part as text, stopping as soon as it grows past the cap (sizes in the ZIP header can lie) */
export async function readPart(zip: JSZip, name: string): Promise<string | null> {
  const entry = zip.file(name);
  if (!entry || entry.dir) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  await new Promise<void>((resolve, reject) => {
    // Not in jszip's type definitions, but public: it inflates in small steps so we can stop early
    const stream = (entry as unknown as { internalStream(t: "uint8array"): ZipStream }).internalStream("uint8array");
    stream
      .on("data", (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > ZIP_LIMITS.maxPartBytes) {
          stream.pause();
          reject(new SourceFileError("A part of this file is too large to read safely."));
          return;
        }
        chunks.push(chunk);
      })
      .on("error", () => reject(new SourceFileError("This file is damaged.")))
      .on("end", () => resolve())
      .resume();
  });
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder("utf-8").decode(all);
}

// ---------- XML ----------

interface El {
  name: string;
  attrs: Record<string, string>;
  children: El[];
  text?: string;
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  allowBooleanAttributes: true,
});

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Only the five XML entities and character references are decoded; nothing user-defined */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] !== "#") return XML_ENTITIES[e.toLowerCase()] ?? m;
    const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

export function parseXml(xml: string): El {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new SourceFileError("This file contains XML features that are not allowed.");
  let raw: unknown;
  try {
    raw = parser.parse(xml);
  } catch {
    throw new SourceFileError("This file is damaged.");
  }
  return { name: "#root", attrs: {}, children: toEls(raw) };
}

function toEls(nodes: unknown): El[] {
  if (!Array.isArray(nodes)) return [];
  const out: El[] = [];
  for (const node of nodes as Record<string, unknown>[]) {
    for (const [key, value] of Object.entries(node)) {
      if (key === ":@") continue;
      if (key === "#text") {
        out.push({ name: "#text", attrs: {}, children: [], text: decodeEntities(String(value)) });
        continue;
      }
      if (key.startsWith("?")) continue;
      const attrs: Record<string, string> = {};
      const rawAttrs = node[":@"] as Record<string, unknown> | undefined;
      if (rawAttrs) for (const [k, v] of Object.entries(rawAttrs)) attrs[k] = decodeEntities(String(v));
      out.push({ name: key, attrs, children: toEls(value), text: undefined });
    }
  }
  return out;
}

function child(el: El | undefined, name: string): El | undefined {
  return el?.children.find((c) => c.name === name);
}

function find(el: El | undefined, path: string[]): El | undefined {
  let cur = el;
  for (const p of path) cur = child(cur, p);
  return cur;
}

function* descendants(el: El, name: string): Generator<El> {
  for (const c of el.children) {
    if (c.name === name) yield c;
    yield* descendants(c, name);
  }
}

function textOf(el: El): string {
  if (el.name === "#text") return el.text ?? "";
  return el.children.map(textOf).join("");
}

function parseRels(xml: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!xml) return map;
  for (const rel of descendants(parseXml(xml), "Relationship")) {
    if (rel.attrs.TargetMode === "External") continue;
    if (rel.attrs.Id && rel.attrs.Target) map.set(rel.attrs.Id, rel.attrs.Target);
  }
  return map;
}

/** Resolves a relationship target against the folder of the part that points to it */
function resolvePath(baseDir: string, target: string): string | null {
  const parts = (target.startsWith("/") ? target.slice(1) : `${baseDir}/${target}`).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join("/");
}

/** Macro-enabled or otherwise unexpected Office files are refused */
async function assertContentTypes(zip: JSZip, main: "ppt" | "word"): Promise<void> {
  const types = (await readPart(zip, "[Content_Types].xml")) ?? "";
  if (/macroEnabled|vbaProject|vnd\.ms-office\.activeX/i.test(types) || zip.file(new RegExp(`^${main}/vbaProject\\.bin$`, "i")).length) {
    throw new SourceFileError("Files with macros are not accepted. Save it as a normal .pptx or .docx and try again.");
  }
}

/** Which Office format a ZIP holds, or null */
export function officeKind(zip: JSZip): "pptx" | "docx" | null {
  if (!zip.file("[Content_Types].xml")) return null;
  if (zip.file("ppt/presentation.xml")) return "pptx";
  if (zip.file("word/document.xml")) return "docx";
  return null;
}

// ---------- PowerPoint ----------

const MIN_PPT_FONT = 400; // hundredths of a point: text under 4pt is not meant to be read

function pptParagraphs(container: El): { text: string; tiny: boolean }[] {
  const out: { text: string; tiny: boolean }[] = [];
  for (const p of descendants(container, "a:p")) {
    let text = "";
    let tinyChars = 0;
    for (const r of p.children) {
      if (r.name === "a:br") text += "\n";
      if (r.name !== "a:r" && r.name !== "a:fld") continue;
      const size = Number(child(r, "a:rPr")?.attrs.sz ?? 0);
      const t = child(r, "a:t");
      if (!t) continue;
      const s = textOf(t);
      if (size && size < MIN_PPT_FONT) {
        tinyChars += s.length;
        continue;
      }
      text += s;
    }
    if (text.trim() || tinyChars) out.push({ text: text.trim(), tiny: tinyChars > 0 });
  }
  return out;
}

export async function extractPptx(zip: JSZip, maxSlides: number): Promise<ExtractResult> {
  await assertContentTypes(zip, "ppt");
  const pres = parseXml((await readPart(zip, "ppt/presentation.xml")) ?? "");
  const rels = parseRels(await readPart(zip, "ppt/_rels/presentation.xml.rels"));
  const presEl = find(pres, ["p:presentation"]);
  const sldSz = child(presEl, "p:sldSz");
  const slideW = Number(sldSz?.attrs.cx ?? 12192000);
  const slideH = Number(sldSz?.attrs.cy ?? 6858000);
  const slideIds = child(presEl, "p:sldIdLst")?.children.filter((c) => c.name === "p:sldId") ?? [];

  const blocks: ExtractedBlock[] = [];
  const warnings: string[] = [];
  let skippedHidden = 0;
  let droppedHiddenText = 0;
  const pageCount = slideIds.length;
  if (pageCount > maxSlides) warnings.push(`Only the first ${maxSlides} of ${pageCount} slides were read.`);

  for (let i = 0; i < Math.min(pageCount, maxSlides); i++) {
    const slideNo = i + 1;
    const target = rels.get(slideIds[i].attrs["r:id"] ?? "");
    const path = target ? resolvePath("ppt", target) : null;
    if (!path || !path.startsWith("ppt/slides/")) continue;
    const xml = await readPart(zip, path);
    if (!xml) continue;
    const slide = parseXml(xml);
    const sld = child(slide, "p:sld");
    if (!sld) continue;
    if (sld.attrs.show === "0") {
      skippedHidden++;
      continue;
    }
    const spTree = find(sld, ["p:cSld", "p:spTree"]);
    if (!spTree) continue;

    let title = "";
    const lines: string[] = [];
    for (const shape of [...descendants(spTree, "p:sp"), ...descendants(spTree, "p:graphicFrame")]) {
      const nv = child(shape, "p:nvSpPr") ?? child(shape, "p:nvGraphicFramePr");
      if (child(nv, "p:cNvPr")?.attrs.hidden === "1" || child(nv, "p:cNvPr")?.attrs.hidden === "true") {
        droppedHiddenText++;
        continue;
      }
      // Shapes placed off the slide are invisible in the show
      const off = find(shape, ["p:spPr", "a:xfrm", "a:off"]) ?? find(shape, ["p:xfrm", "a:off"]);
      if (off) {
        const x = Number(off.attrs.x ?? 0);
        const y = Number(off.attrs.y ?? 0);
        if (x >= slideW || y >= slideH || x < -slideW || y < -slideH) {
          droppedHiddenText++;
          continue;
        }
      }
      const phType = find(nv, ["p:nvPr", "p:ph"])?.attrs.type;
      if (phType === "sldNum" || phType === "dt" || phType === "ftr") continue;
      const paras = pptParagraphs(shape);
      if (paras.some((p) => p.tiny)) droppedHiddenText++;
      const text = paras.map((p) => p.text).filter(Boolean).join("\n");
      if (!text) continue;
      if ((phType === "title" || phType === "ctrTitle") && !title) title = text.replace(/\n/g, " ");
      else lines.push(text);
    }
    if (title || lines.length) blocks.push({ ref: { slide: slideNo }, heading: title || undefined, text: lines.join("\n") });

    // Speaker notes, kept and labelled
    const slideRels = parseRels(await readPart(zip, path.replace(/^ppt\/slides\/(.+)$/, "ppt/slides/_rels/$1.rels")));
    for (const t of slideRels.values()) {
      if (!t.includes("notesSlide")) continue;
      const notesPath = resolvePath("ppt/slides", t);
      if (!notesPath?.startsWith("ppt/notesSlides/")) continue;
      const notesXml = await readPart(zip, notesPath);
      if (!notesXml) continue;
      const notesTree = find(parseXml(notesXml), ["p:notes", "p:cSld", "p:spTree"]);
      if (!notesTree) continue;
      const notes: string[] = [];
      for (const shape of descendants(notesTree, "p:sp")) {
        const phType = find(shape, ["p:nvSpPr", "p:nvPr", "p:ph"])?.attrs.type;
        if (phType !== "body") continue;
        notes.push(...pptParagraphs(shape).map((p) => p.text).filter(Boolean));
      }
      if (notes.length) blocks.push({ ref: { slide: slideNo }, text: `Speaker notes: ${notes.join("\n")}`, notes: true });
    }
  }
  if (skippedHidden) warnings.push(`${skippedHidden} hidden slide${skippedHidden === 1 ? " was" : "s were"} skipped.`);
  if (droppedHiddenText) warnings.push("Some hidden, tiny or off-slide text was left out.");
  return { inputType: "pptx", pageCount, blocks, visionPages: [], warnings, hiddenText: droppedHiddenText > 0 };
}

// ---------- Word ----------

const MIN_DOCX_HALF_POINTS = 6; // 3pt

function runHidden(rPr: El | undefined): boolean {
  if (!rPr) return false;
  for (const name of ["w:vanish", "w:specVanish", "w:webHidden"]) {
    const el = child(rPr, name);
    if (el && el.attrs["w:val"] !== "0" && el.attrs["w:val"] !== "false") return true;
  }
  const sz = Number(child(rPr, "w:sz")?.attrs["w:val"] ?? 0);
  if (sz && sz < MIN_DOCX_HALF_POINTS) return true;
  // White text with no background colour behind it
  const color = child(rPr, "w:color")?.attrs["w:val"]?.toUpperCase();
  if (color === "FFFFFF" && !child(rPr, "w:shd") && !child(rPr, "w:highlight")) return true;
  return false;
}

interface DocxStats {
  hidden: number;
}

function docxParagraphText(p: El, stats: DocxStats): string {
  let out = "";
  const walk = (el: El) => {
    for (const c of el.children) {
      switch (c.name) {
        case "w:del":
        case "w:moveFrom":
        case "w:instrText":
        case "w:delText":
        case "w:commentReference":
        case "w:footnoteReference":
        case "w:endnoteReference":
        case "w:drawing":
        case "w:pict":
        case "w:object":
          break;
        case "w:r":
          if (runHidden(child(c, "w:rPr"))) {
            stats.hidden++;
            break;
          }
          for (const rc of c.children) {
            if (rc.name === "w:t") out += textOf(rc);
            else if (rc.name === "w:tab") out += "\t";
            else if (rc.name === "w:br" || rc.name === "w:cr") out += "\n";
          }
          break;
        case "w:pPr":
          break;
        default:
          // Inserted text, hyperlinks, smart tags, content controls: their runs are visible
          walk(c);
      }
    }
  };
  walk(p);
  return out.trim();
}

export async function extractDocx(zip: JSZip): Promise<ExtractResult> {
  await assertContentTypes(zip, "word");
  const doc = parseXml((await readPart(zip, "word/document.xml")) ?? "");
  const body = find(doc, ["w:document", "w:body"]);
  const blocks: ExtractedBlock[] = [];
  const stats: DocxStats = { hidden: 0 };
  let section = 1;
  let heading: string | undefined;
  let lines: string[] = [];
  let charsInSection = 0;

  const flush = () => {
    if (lines.length || heading) blocks.push({ ref: { section }, heading, text: lines.join("\n") });
    lines = [];
    charsInSection = 0;
  };

  const handleParagraph = (p: El) => {
    const pPr = child(p, "w:pPr");
    // A paragraph mark formatted hidden hides the whole paragraph
    if (runHidden(child(pPr, "w:rPr")) && child(child(pPr, "w:rPr"), "w:vanish")) {
      stats.hidden++;
      return;
    }
    const text = docxParagraphText(p, stats);
    if (!text) return;
    const style = child(pPr, "w:pStyle")?.attrs["w:val"] ?? "";
    const outline = child(pPr, "w:outlineLvl")?.attrs["w:val"];
    const isHeading = /^(heading|title|subtitle)/i.test(style) || (outline !== undefined && Number(outline) < 4);
    if (isHeading && text.length <= 200) {
      flush();
      section++;
      heading = text;
      return;
    }
    lines.push(text);
    charsInSection += text.length;
    // Long stretches without headings still get a fresh reference every ~3000 characters
    if (charsInSection > 3000) {
      flush();
      section++;
    }
  };

  const walkBody = (el: El | undefined) => {
    if (!el) return;
    for (const c of el.children) {
      if (c.name === "w:p") handleParagraph(c);
      else if (c.name === "w:tbl") {
        for (const row of descendants(c, "w:tr")) {
          const cells = row.children
            .filter((x) => x.name === "w:tc")
            .map((cell) => [...descendants(cell, "w:p")].map((p) => docxParagraphText(p, stats)).filter(Boolean).join(" "));
          const line = cells.join(" | ").trim();
          if (line.replace(/[|\s]/g, "")) lines.push(line);
        }
      } else if (c.name === "w:sdt") walkBody(child(c, "w:sdtContent"));
      else if (c.name === "w:ins" || c.name === "w:customXml") walkBody(c);
    }
  };
  walkBody(body);
  flush();

  const warnings = stats.hidden ? ["Some hidden or tiny text was left out."] : [];
  // Word files have no fixed pages; about 3,000 characters make a printed page
  const chars = blocks.reduce((n, b) => n + b.text.length + (b.heading?.length ?? 0), 0);
  return { inputType: "docx", pageCount: Math.max(1, Math.ceil(chars / 3000)), blocks, visionPages: [], warnings, hiddenText: stats.hidden > 0 };
}
