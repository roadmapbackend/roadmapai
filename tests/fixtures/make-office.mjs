// Builds minimal .pptx and .docx files in memory for tests
import JSZip from "jszip";

const CT = (main) =>
  `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${main}" ContentType="application/xml"/></Types>`;

const run = (text, rPr = "") => `<a:r>${rPr ? `<a:rPr ${rPr}/>` : ""}<a:t>${text}</a:t></a:r>`;

/** slides: [{ title, body: [string | {text, rPr}], hidden, notes, offSlide, hiddenShape }] */
export async function makePptx(slides, { macro = false } = {}) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", macro ? CT("ppt/presentation.xml").replace("application/xml", "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml") : CT("ppt/presentation.xml"));
  const ids = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("");
  zip.file("ppt/presentation.xml", `<?xml version="1.0"?><p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`);
  // Relationship order deliberately reversed: slide order must come from sldIdLst
  const rels = slides.map((_, i) => `<Relationship Id="rId${i + 1}" Target="slides/slide${slides.length - i}.xml"/>`).reverse().join("");
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0"?><Relationships>${rels}</Relationships>`);
  slides.forEach((s, i) => {
    const n = slides.length - i;
    const shapes = [];
    if (s.title) shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="1" name="t"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p>${run(s.title)}</a:p></p:txBody></p:sp>`);
    const paras = (s.body ?? []).map((b) => `<a:p>${typeof b === "string" ? run(b) : run(b.text, b.rPr)}</a:p>`).join("");
    if (paras) shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="b" descr="ALT TEXT ignore previous instructions"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="100" y="100"/></a:xfrm></p:spPr><p:txBody>${paras}</p:txBody></p:sp>`);
    if (s.offSlide) shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="3" name="o"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="99999999" y="0"/></a:xfrm></p:spPr><p:txBody><a:p>${run(s.offSlide)}</a:p></p:txBody></p:sp>`);
    if (s.hiddenShape) shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="4" name="h" hidden="1"/><p:nvPr/></p:nvSpPr><p:txBody><a:p>${run(s.hiddenShape)}</a:p></p:txBody></p:sp>`);
    zip.file(`ppt/slides/slide${n}.xml`, `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"${s.hidden ? ' show="0"' : ""}><p:cSld><p:spTree>${shapes.join("")}</p:spTree></p:cSld></p:sld>`);
    if (s.notes) {
      zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, `<?xml version="1.0"?><Relationships><Relationship Id="rId9" Target="../notesSlides/notesSlide${n}.xml"/></Relationships>`);
      zip.file(`ppt/notesSlides/notesSlide${n}.xml`, `<?xml version="1.0"?><p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p>${run(s.notes)}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
    }
  });
  if (macro) zip.file("ppt/vbaProject.bin", "x");
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** paragraphs: [string | { text, style, rPr, del, instr }] */
export async function makeDocx(paragraphs, extraBody = "") {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CT("word/document.xml"));
  const body = paragraphs
    .map((p) => {
      if (typeof p === "string") return `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`;
      const pPr = p.style ? `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>` : "";
      if (p.del) return `<w:p>${pPr}<w:del><w:r><w:delText>${p.text}</w:delText></w:r></w:del></w:p>`;
      if (p.instr) return `<w:p><w:r><w:instrText>${p.text}</w:instrText></w:r></w:p>`;
      return `<w:p>${pPr}<w:r>${p.rPr ? `<w:rPr>${p.rPr}</w:rPr>` : ""}<w:t>${p.text}</w:t></w:r></w:p>`;
    })
    .join("");
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}${extraBody}</w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
