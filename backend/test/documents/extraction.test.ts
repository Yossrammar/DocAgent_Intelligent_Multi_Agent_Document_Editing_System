import { afterAll, describe, expect, it } from "vitest";
import { DocumentExtractionService } from "../../src/services/documents/extraction-service.js";
import { ocrEngine } from "../../src/services/documents/ocr/ocr-engine.js";
import { detectLanguage, finalizeBlocks, qualityReport, serializeBlocks } from "../../src/services/documents/structure.js";
import type { ExtractionContext } from "../../src/types/documents.js";
import * as F from "../fixtures/generate.js";

const service = new DocumentExtractionService();
const stages: string[] = [];
const ctx = (signal = new AbortController().signal): ExtractionContext => ({
  signal,
  fileName: "fixture",
  progress: (u) => void (u.stage && stages.push(u.stage)),
});
afterAll(() => ocrEngine.terminate());

describe("PDF extraction", () => {
  it("extracts a multi-page bilingual PDF with real page sources and font-size headings", async () => {
    const r = await service.extract("pdf", F.makeTextPdf(F.PDF_PAGES), ctx());
    expect(r.method).toBe("native");
    expect(r.pageCount).toBe(2);
    expect(r.pages.map((p) => p.method)).toEqual(["native", "native"]);
    const headings = r.blocks.filter((b) => b.type === "heading").map((b) => b.text);
    expect(headings).toEqual(["Rapport annuel 2026", "Contexte", "Annual results"]);
    const french = r.blocks.find((b) => b.text.includes("unanimité"));
    expect(french?.source).toMatchObject({ origin: "pdf_text", page: 1 });
    expect(french?.source.label).toMatch(/^Page 1, paragraph \d+$/);
    expect(r.blocks.filter((b) => b.type === "list_item").map((b) => b.text)).toEqual(["First recommendation", "Second recommendation"]);
    expect(r.blocks.every((b) => b.ocrConfidence === undefined)).toBe(true);
    expect(r.metadata.title).toBe("DocPulse sample");
  });
  it("reports empty pages instead of inventing content", async () => {
    const r = await service.extract("pdf", F.makeTextPdf([[{ text: "Only page with text in this file." }], []]), ctx());
    expect(r.pages[1]).toMatchObject({ number: 2, method: "empty" });
    expect(r.warnings.map((w) => w.code)).toContain("EMPTY_PAGE");
  });
  it("OCRs a scanned PDF page by page and marks it as OCR", { timeout: 120000 }, async () => {
    const jpg = F.makeTextImage(F.OCR_LINES, "jpeg");
    stages.length = 0;
    const r = await service.extract("pdf", F.makeImagePdf([jpg, jpg]), ctx());
    expect(r.method).toBe("ocr");
    expect(r.pages.map((p) => p.method)).toEqual(["ocr", "ocr"]);
    expect(stages).toContain("ocr");
    const text = r.blocks.map((b) => b.text).join(" ");
    expect(text).toMatch(/scanned text/i);
    expect(text).toMatch(/numérisés/);
    expect(r.blocks[0].source).toMatchObject({ origin: "pdf_ocr", page: 1 });
    expect(r.blocks[0].source.region).toBeDefined();
    expect(typeof r.blocks[0].ocrConfidence).toBe("number");
  });
  it("rejects malformed PDFs safely", async () => {
    await expect(service.extract("pdf", Buffer.from("%PDF-1.4\nthis is not a pdf"), ctx())).rejects.toMatchObject({ code: "MALFORMED_FILE" });
  });
  it("honours cancellation", async () => {
    const c = new AbortController();
    c.abort();
    await expect(service.extract("pdf", F.makeTextPdf(F.PDF_PAGES), ctx(c.signal))).rejects.toBeDefined();
  });
});

describe("DOCX extraction", () => {
  it("keeps headings, lists, tables and captions with section sources and no page numbers", async () => {
    const r = await service.extract("docx", await F.makeDocx(), ctx());
    const types = r.blocks.map((b) => b.type);
    expect(types).toEqual(["heading", "paragraph", "heading", "list_item", "list_item", "heading", "table", "caption", "paragraph"]);
    const table = r.blocks.find((b) => b.type === "table");
    expect(table?.table?.rows).toEqual([["Poste", "Montant"], ["Pistes cyclables", "2 M€"], ["Bus", "5 M€"]]);
    expect(r.blocks.every((b) => b.page === undefined && b.source.page === undefined)).toBe(true);
    expect(r.blocks[6].source.label).toBe("Section 3, block 7");
    expect(r.metadata.title).toBe("Plan de mobilité durable");
    expect(r.previewHtml).toContain("<h1>");
  });
  it("reports macros as ignored and never keeps scripts in the preview", async () => {
    const r = await service.extract("docx", await F.makeDocx({ macro: true }), ctx());
    expect(r.unsupportedContent.join(" ")).toMatch(/Macros were detected and ignored/);
    expect(r.previewHtml).not.toMatch(/<script|onerror|<img/i);
  });
});

describe("Text and Markdown extraction", () => {
  it("splits TXT into paragraphs and list items with line sources, never guessing headings", async () => {
    const r = await service.extract("txt", Buffer.from(F.SAMPLE_TEXT), ctx());
    expect(r.blocks.some((b) => b.type === "heading")).toBe(false);
    expect(r.blocks.filter((b) => b.type === "list_item")).toHaveLength(2);
    expect(r.blocks[1].source).toMatchObject({ origin: "txt", line: 3 });
  });
  it("parses Markdown structure and drops raw HTML", async () => {
    const r = await service.extract("markdown", Buffer.from(F.SAMPLE_MARKDOWN), ctx());
    expect(r.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "heading", "list_item", "list_item", "table", "paragraph"]);
    expect(r.blocks[1].text).toBe("DocPulse transforme vos documents en jumeaux numériques.");
    expect(r.blocks.map((b) => b.text).join(" ")).not.toContain("script");
    expect(r.unsupportedContent.join(" ")).toMatch(/raw HTML/);
    expect(r.blocks[2].source).toMatchObject({ line: 5, section: 2 });
  });
  it("labels direct input sources", async () => {
    const r = await service.extract("text_input", Buffer.from("# Titre\n\nPremier paragraphe.\n\nSecond paragraph."), ctx());
    expect(r.method).toBe("direct_input");
    expect(r.blocks[2].source.label).toBe("Direct text input, paragraph 3");
  });
});

describe("Image OCR", () => {
  for (const format of ["png", "jpeg", "webp"] as const)
    it(`recognises French and English text in ${format.toUpperCase()}`, { timeout: 120000 }, async () => {
      const r = await service.extract("image", F.makeTextImage(F.OCR_LINES, format).data, ctx());
      expect(r.method).toBe("ocr");
      const text = r.blocks.map((b) => b.text).join(" ");
      expect(text).toMatch(/DocPulse OCR test page/);
      expect(text).toMatch(/recognized locally/);
      expect(r.blocks[0].ocrConfidence).toBeGreaterThan(60);
      expect(r.blocks[0].source.label).toBe("OCR page 1, text region 1");
    });
  it("rejects undecodable images", async () => {
    const bad = Buffer.concat([F.makeTextImage(["x"]).data.subarray(0, 40), Buffer.alloc(100)]);
    await expect(service.extract("image", bad, ctx())).rejects.toMatchObject({ code: "MALFORMED_FILE" });
  });
});

describe("Structuring", () => {
  it("assigns deterministic ids, parent headings and an honest quality report", async () => {
    const r = await service.extract("pdf", F.makeTextPdf(F.PDF_PAGES), ctx());
    const a = finalizeBlocks(r.blocks, "checksum");
    const b = finalizeBlocks(r.blocks, "checksum");
    expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id));
    expect(new Set(a.map((x) => x.id)).size).toBe(a.length);
    expect(a[1].parentId).toBe(a[0].id);
    const q = qualityReport(a, r);
    expect(q.readable).toBe(true);
    expect(q.ocrMeanConfidence).toBeUndefined();
    expect(q.disclaimer).toMatch(/not.*factual|nothing about whether/i);
    expect(serializeBlocks(a)).toMatch(/^# Rapport annuel 2026/);
  });
  it("detects French and English only with a clear margin", () => {
    expect(detectLanguage("Le conseil a voté le budget de la ville et les élus ont validé les projets pour les habitants du quartier dans le cadre de cette année. ".repeat(3))?.code).toBe("fr");
    expect(detectLanguage("The council approved the budget of the city and the members have validated the projects for the residents of the district this year. ".repeat(3))?.code).toBe("en");
    expect(detectLanguage("Short text")).toBeUndefined();
  });
});
