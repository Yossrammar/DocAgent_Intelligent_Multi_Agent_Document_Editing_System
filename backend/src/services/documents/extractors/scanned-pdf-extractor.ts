import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { env } from "../../../config/env.js";
import type { ExtractionContext, ExtractionResult, ExtractionWarning, Extractor, PageInfo, RawBlock } from "../../../types/documents.js";
import { ocrEngine, type OcrEngine } from "../ocr/ocr-engine.js";
import { openPdf, pageSize, renderPage } from "./pdf-common.js";
import { ocrBlocks, ocrWarnings } from "./image-extractor.js";

/**
 * OCR for PDF pages that have no usable text layer (scans, photos). Used per
 * page by PdfExtractor, or standalone to OCR every page of a PDF.
 */
export class ScannedPdfExtractor implements Extractor {
  readonly kinds = ["pdf"] as const;
  constructor(private ocr: OcrEngine = ocrEngine) {}

  async ocrPage(
    page: PDFPageProxy,
    number: number,
    context: ExtractionContext,
    position: { index: number; total: number },
  ): Promise<{ blocks: RawBlock[]; info: PageInfo; warnings: ExtractionWarning[] }> {
    const message = `OCR on page ${number} (${position.index} of ${position.total} scanned page${position.total > 1 ? "s" : ""})`;
    context.progress({ stage: "ocr", current: position.index - 1, total: position.total, message });
    const { png, scale } = await renderPage(page);
    context.signal.throwIfAborted();
    const result = await this.ocr.recognize(png, context.signal);
    const blocks = ocrBlocks(result.regions, "pdf_ocr", number, scale);
    context.progress({ stage: "ocr", current: position.index, total: position.total, message });
    return {
      blocks,
      info: { number, method: blocks.length ? "ocr" : "empty", characters: blocks.reduce((n, b) => n + b.text.length, 0), ocrConfidence: result.confidence, ...pageSize(page) },
      warnings: [
        ...ocrWarnings(result.regions, number),
        ...(blocks.length ? [] : [{ code: "OCR_NO_TEXT", message: `OCR found no readable text on page ${number}.`, page: number }]),
      ],
    };
  }

  async extract(input: Buffer, context: ExtractionContext): Promise<ExtractionResult> {
    const doc = await openPdf(input, context.signal);
    try {
      const total = Math.min(doc.numPages, env.DOC_MAX_OCR_PAGES);
      const result: ExtractionResult = { method: "ocr", blocks: [], pages: [], pageCount: doc.numPages, metadata: { ocrEngine: "Tesseract (local)" }, warnings: [], unsupportedContent: [], formattingLoss: ["Scanned pages are read from pixels: headings and tables are not reconstructed."] };
      for (let n = 1; n <= doc.numPages; n++) {
        context.signal.throwIfAborted();
        if (n > total) {
          result.pages.push({ number: n, method: "skipped", characters: 0 });
          continue;
        }
        const page = await doc.getPage(n);
        const out = await this.ocrPage(page, n, context, { index: n, total });
        result.blocks.push(...out.blocks);
        result.pages.push(out.info);
        result.warnings.push(...out.warnings);
        page.cleanup();
      }
      if (doc.numPages > total) result.warnings.push({ code: "OCR_PAGE_LIMIT", message: `Only the first ${total} pages were OCR'd (limit DOC_MAX_OCR_PAGES).` });
      return result;
    } finally {
      await doc.loadingTask.destroy();
    }
  }
}
