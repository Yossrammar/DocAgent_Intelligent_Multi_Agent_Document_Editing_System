// Deterministic, synthetic test documents. No personal or confidential data.
import { createCanvas } from "@napi-rs/canvas";
import JSZip from "jszip";

function pdfFromObjects(objects: Buffer[]): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let length = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${length}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}
const stream = (dict: string, data: Buffer) =>
  Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export interface PdfLine {
  text: string;
  size?: number;
}
/** Text PDF (Helvetica, WinAnsi → French accents supported). One array per page. */
export function makeTextPdf(pages: PdfLine[][], title = "DocPulse sample"): Buffer {
  const pageCount = pages.length;
  const objects: Buffer[] = [];
  objects.push(Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"));
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects.push(Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`));
  objects.push(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  pages.forEach((lines, i) => {
    let y = 760;
    const ops = lines
      .map((line) => {
        const size = line.size ?? 11;
        y -= line.text ? size * 1.45 : size * 1.6;
        return line.text ? `BT /F1 ${size} Tf 56 ${y.toFixed(1)} Td (${esc(line.text)}) Tj ET` : "";
      })
      .join("\n");
    objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`));
    objects.push(stream("", Buffer.from(ops, "latin1")));
  });
  objects.push(Buffer.from(`<< /Title (${esc(title)}) /Producer (DocPulse fixtures) >>`, "latin1"));
  return pdfFromObjects(objects);
}

/** "Scanned" PDF: each page is only a JPEG image, no text layer. */
export function makeImagePdf(jpegs: { data: Buffer; width: number; height: number }[]): Buffer {
  const objects: Buffer[] = [];
  objects.push(Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"));
  objects.push(Buffer.from(`<< /Type /Pages /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${jpegs.length} >>`));
  jpegs.forEach((img, i) => {
    const page = 3 + i * 3;
    const w = 612;
    const h = Math.round((612 * img.height) / img.width);
    objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im1 ${page + 1} 0 R >> >> /Contents ${page + 2} 0 R >>`));
    objects.push(stream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, img.data));
    objects.push(stream("", Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Im1 Do Q`, "latin1")));
  });
  objects.push(Buffer.from("<< /Producer (DocPulse fixtures) >>"));
  return pdfFromObjects(objects);
}

/** Renders text lines to an image, like a clean scan or screenshot. */
export function makeTextImage(lines: string[], format: "png" | "jpeg" | "webp" = "png") {
  const width = 1600;
  const height = 140 + lines.length * 78;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#111111";
  ctx.font = "48px Arial, 'Segoe UI', sans-serif";
  lines.forEach((line, i) => ctx.fillText(line, 70, 110 + i * 78));
  const data = format === "png" ? canvas.toBuffer("image/png") : format === "jpeg" ? canvas.toBuffer("image/jpeg", 92) : canvas.toBuffer("image/webp", 95);
  return { data, width, height };
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (text: string, style?: string, numbered = false) =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${numbered ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ""}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;

/** Minimal valid DOCX with headings, list, table and caption (styles + numbering). */
export async function makeDocx(options: { macro?: boolean } = {}) {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Plan de mobilité durable</dc:title><dc:creator>DocPulse fixtures</dc:creator></cp:coreProperties>`);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`);
  const style = (id: string, name: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
  zip.file("word/styles.xml", `<?xml version="1.0" encoding="UTF-8"?><w:styles ${W}>${style("Normal", "Normal")}${style("Heading1", "heading 1")}${style("Heading2", "heading 2")}${style("Caption", "Caption")}${style("ListParagraph", "List Paragraph")}</w:styles>`);
  zip.file("word/numbering.xml", `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  const body = [
    p("Plan de mobilité durable", "Heading1"),
    p("La ville réduit de 30 % les émissions liées aux déplacements d’ici 2030."),
    p("Objectifs", "Heading2"),
    p("Développer les pistes cyclables", "ListParagraph", true),
    p("Renforcer le réseau de bus", "ListParagraph", true),
    p("Budget", "Heading2"),
    `<w:tbl><w:tr>${cell("Poste")}${cell("Montant")}</w:tr><w:tr>${cell("Pistes cyclables")}${cell("2 M€")}</w:tr><w:tr>${cell("Bus")}${cell("5 M€")}</w:tr></w:tbl>`,
    p("Tableau 1 : répartition du budget", "Caption"),
    p("The plan will be reviewed every year by the council."),
  ].join("");
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  if (options.macro) zip.file("word/vbaProject.bin", Buffer.from("not executed"));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export const SAMPLE_MARKDOWN = `# Guide de démarrage

DocPulse transforme vos documents en **jumeaux numériques**.

## Étapes

1. Importer un fichier
2. Vérifier l'extraction

| Format | OCR |
| --- | --- |
| PDF | Oui |
| DOCX | Non |

<script>alert('x')</script>

Final paragraph in English for the bilingual check.
`;

export const SAMPLE_TEXT = `Rapport de test

Ce document contient plusieurs paragraphes en français. Il sert à vérifier
l'extraction du texte brut et le découpage en paragraphes.

- premier point
- second point

The final paragraph is written in English to test bilingual content.
`;

export const PDF_PAGES: PdfLine[][] = [
  [
    { text: "Rapport annuel 2026", size: 22 },
    { text: "" },
    { text: "La plateforme DocPulse analyse les documents de la collectivité." },
    { text: "Elle garantit une traçabilité complète des sources et des données." },
    { text: "" },
    { text: "Contexte", size: 15 },
    { text: "Le budget a été voté à l'unanimité en séance publique." },
  ],
  [
    { text: "Annual results", size: 15 },
    { text: "Revenue increased by twelve percent compared to last year." },
    { text: "The council approved the sustainability programme." },
    { text: "" },
    { text: "- First recommendation" },
    { text: "- Second recommendation" },
  ],
];

export const OCR_LINES = ["DocPulse OCR test page", "Les documents numérisés sont lus", "The scanned text is recognized locally"];
