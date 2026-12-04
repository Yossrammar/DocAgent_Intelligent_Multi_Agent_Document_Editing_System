import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { env } from "../../../config/env.js";
import type { ExtractionContext, ExtractionResult, Extractor, PageInfo, RawBlock } from "../../../types/documents.js";
import { collapse, listMarker } from "../structure.js";
import { openPdf, pageHasImages, pageSize } from "./pdf-common.js";
import { ScannedPdfExtractor } from "./scanned-pdf-extractor.js";

interface Line {
  text: string;
  y: number;
  x: number;
  size: number;
}

/** Rebuilds visual lines from PDF.js text items using their real coordinates. */
export function toLines(items: TextItem[]): Line[] {
  const lines: Line[] = [];
  let current: (Line & { end: number }) | undefined;
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const [, , c, d, x, y] = item.transform;
    const size = Math.max(item.height || 0, Math.hypot(c, d)) || 1;
    if (item.str) {
      if (current && Math.abs(current.y - y) <= size * 0.5) {
        const gap = x - current.end;
        if (gap > size * 0.15 && !current.text.endsWith(" ") && !item.str.startsWith(" ")) current.text += " ";
        current.text += item.str;
        current.end = x + item.width;
        current.size = Math.max(current.size, size);
      } else {
        current = { text: item.str, x, y, size, end: x + item.width };
        lines.push(current);
      }
    }
    if (item.hasEOL) current = undefined;
  }
  return lines
    .map((l) => ({ text: collapse(l.text), x: l.x, y: l.y, size: Math.round(l.size * 10) / 10 }))
    .filter((l) => l.text);
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Groups lines into blocks. Headings are only emitted when the font size is
 * measurably larger than the document's body text (≥ 1.2×); nothing else is
 * guessed. Tables are not reconstructed from PDF coordinates.
 */
export function linesToBlocks(lines: Line[], page: number, bodySize: number): RawBlock[] {
  const blocks: RawBlock[] = [];
  const gaps = lines.slice(1).map((l, i) => lines[i].y - l.y).filter((g) => g > 0);
  const lineGap = median(gaps) || bodySize * 1.2;
  let open: { block: RawBlock; last: Line } | undefined;
  const label = (type: RawBlock["type"], n: number) =>
    `Page ${page}, ${type === "heading" ? "heading" : type === "list_item" ? "list item" : "paragraph"} ${n}`;
  const start = (type: RawBlock["type"], line: Line, extra: Partial<RawBlock> = {}) => {
    const n = blocks.length + 1;
    const block: RawBlock = { type, text: line.text, page, ...extra, source: { origin: "pdf_text", page, paragraph: n, label: label(type, n) } };
    blocks.push(block);
    open = { block, last: line };
  };
  const append = (line: Line) => {
    if (!open) return;
    const t = open.block.text;
    open.block.text = /\p{L}-$/u.test(t) && /^\p{Ll}/u.test(line.text) ? t.slice(0, -1) + line.text : `${t} ${line.text}`;
    open.last = line;
  };
  for (const line of lines) {
    const ratio = bodySize ? line.size / bodySize : 1;
    const heading = ratio >= 1.2 && line.text.length <= 160 && /\p{L}/u.test(line.text);
    const gap = open ? open.last.y - line.y : Infinity;
    const close = gap > 0 && gap <= lineGap * 1.6;
    if (heading) {
      if (open?.block.type === "heading" && close && Math.abs(open.last.size - line.size) < 0.5) append(line);
      else start("heading", line, { level: ratio >= 1.8 ? 1 : ratio >= 1.45 ? 2 : 3 });
      continue;
    }
    const item = listMarker(line.text);
    if (item) {
      start("list_item", { ...line, text: item.text }, { ordered: item.ordered, marker: item.marker });
      continue;
    }
    const sameStyle = open && Math.abs(open.last.size - line.size) < Math.max(0.6, line.size * 0.15);
    if (open && open.block.type !== "heading" && close && sameStyle && (open.block.type !== "list_item" || line.x > open.last.x - 1))
      append(line);
    else start("paragraph", line);
  }
  return blocks;
}

export class PdfExtractor implements Extractor {
  readonly kinds = ["pdf"] as const;
  constructor(private scanned = new ScannedPdfExtractor()) {}

  async extract(input: Buffer, context: ExtractionContext): Promise<ExtractionResult> {
    const doc = await openPdf(input, context.signal);
    try {
      const total = doc.numPages;
      const pages: { number: number; lines: Line[]; chars: number; images: boolean; size: { width: number; height: number } }[] = [];
      for (let n = 1; n <= total; n++) {
        context.signal.throwIfAborted();
        context.progress({ stage: "extracting", current: n - 1, total, message: `Reading page ${n} of ${total}` });
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const lines = toLines(content.items as TextItem[]);
        const chars = lines.reduce((s, l) => s + l.text.replace(/\s/g, "").length, 0);
        pages.push({ number: n, lines, chars, images: await pageHasImages(page), size: pageSize(page) });
        page.cleanup();
      }
      context.progress({ stage: "extracting", current: total, total, message: `Read ${total} page${total > 1 ? "s" : ""}` });

      const sizes = pages.flatMap((p) => p.lines.flatMap((l) => Array(Math.min(50, l.text.length)).fill(l.size)));
      const bodySize = median(sizes);
      const needsOcr = pages.filter((p) => p.chars < env.DOC_OCR_MIN_PAGE_CHARS && p.images);
      const ocrTargets = needsOcr.slice(0, env.DOC_MAX_OCR_PAGES);
      const result: ExtractionResult = {
        method: "native",
        blocks: [],
        pages: [],
        pageCount: total,
        metadata: {},
        warnings: [],
        unsupportedContent: [],
        formattingLoss: ["PDF layout (columns, fonts, exact positions) is simplified into reading-order blocks.", "Tables in PDFs are not reconstructed; their cells appear as text lines."],
      };
      const imagePagesWithText: number[] = [];
      let ocrIndex = 0;
      for (const p of pages) {
        context.signal.throwIfAborted();
        if (ocrTargets.includes(p)) {
          ocrIndex += 1;
          const page = await doc.getPage(p.number);
          const out = await this.scanned.ocrPage(page, p.number, context, { index: ocrIndex, total: ocrTargets.length });
          page.cleanup();
          // Keep any sparse native text found on the page too (e.g. a stamped page number).
          result.blocks.push(...linesToBlocks(p.lines, p.number, bodySize), ...out.blocks);
          result.pages.push(out.info);
          result.warnings.push(...out.warnings);
          continue;
        }
        let info: PageInfo;
        if (needsOcr.includes(p)) {
          info = { number: p.number, method: "skipped", characters: p.chars, ...p.size };
          result.warnings.push({ code: "OCR_PAGE_LIMIT", message: `Page ${p.number} looks scanned but exceeds the OCR page limit (${env.DOC_MAX_OCR_PAGES}).`, page: p.number });
        } else if (!p.chars) {
          info = { number: p.number, method: "empty", characters: 0, ...p.size };
          result.warnings.push({ code: "EMPTY_PAGE", message: `Page ${p.number} contains no extractable text.`, page: p.number });
        } else info = { number: p.number, method: "native", characters: p.chars, ...p.size };
        if (p.images && p.chars >= env.DOC_OCR_MIN_PAGE_CHARS) imagePagesWithText.push(p.number);
        result.blocks.push(...linesToBlocks(p.lines, p.number, bodySize));
        result.pages.push(info);
      }
      const ocrPages = result.pages.filter((p) => p.method === "ocr").length;
      const nativePages = result.pages.filter((p) => p.method === "native").length;
      result.method = ocrPages && nativePages ? "hybrid" : ocrPages ? "ocr" : "native";
      if (ocrPages) result.formattingLoss.push("Scanned pages are read from pixels: headings and tables are not reconstructed on those pages.");
      if (imagePagesWithText.length)
        result.unsupportedContent.push(`Images on page(s) ${imagePagesWithText.slice(0, 20).join(", ")} were not OCR'd because those pages already have a text layer.`);

      const meta = await doc.getMetadata().catch(() => undefined);
      const info = (meta?.info ?? {}) as Record<string, unknown>;
      for (const [key, field] of [["title", "Title"], ["author", "Author"], ["subject", "Subject"], ["creator", "Creator"], ["producer", "Producer"], ["pdfVersion", "PDFFormatVersion"]] as const)
        if (typeof info[field] === "string" && collapse(info[field] as string)) result.metadata[key] = collapse(info[field] as string).slice(0, 300);
      if (info.IsAcroFormPresent) result.unsupportedContent.push("Interactive form fields are not extracted.");
      const attachments = await doc.getAttachments().catch(() => null);
      if (attachments && Object.keys(attachments).length)
        result.unsupportedContent.push(`${Object.keys(attachments).length} embedded attachment(s) were ignored.`);
      if (bodySize) result.metadata.bodyFontSize = bodySize;
      if (result.blocks.some((b) => b.type === "heading")) result.metadata.headingDetection = "font size relative to body text";
      return result;
    } finally {
      await doc.loadingTask.destroy();
    }
  }
}
