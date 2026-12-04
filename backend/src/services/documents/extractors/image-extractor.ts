import type { ExtractionContext, ExtractionResult, Extractor, RawBlock } from "../../../types/documents.js";
import { ocrEngine, type OcrEngine, type OcrRegion } from "../ocr/ocr-engine.js";
import { prepareImageForOcr } from "../ocr/image-prep.js";
import { LOW_OCR_CONFIDENCE, listMarker } from "../structure.js";

/** OCR regions → blocks. Regions are Tesseract paragraphs; no headings are guessed. */
export function ocrBlocks(regions: OcrRegion[], origin: "image_ocr" | "pdf_ocr", page: number, scale = 1): RawBlock[] {
  return regions.map((r, i) => {
    const item = listMarker(r.text);
    const region = {
      x0: Math.round(r.region.x0 / scale),
      y0: Math.round(r.region.y0 / scale),
      x1: Math.round(r.region.x1 / scale),
      y1: Math.round(r.region.y1 / scale),
    };
    return {
      type: item ? ("list_item" as const) : ("paragraph" as const),
      text: item ? item.text : r.text,
      ...(item ? { ordered: item.ordered, marker: item.marker } : {}),
      page,
      ocrConfidence: r.confidence,
      source: {
        origin,
        page,
        paragraph: i + 1,
        region,
        label: `OCR page ${page}, text region ${i + 1}`,
      },
    };
  });
}

export function ocrWarnings(regions: OcrRegion[], page: number) {
  const low = regions.filter((r) => r.confidence < LOW_OCR_CONFIDENCE).length;
  return low
    ? [{ code: "OCR_LOW_CONFIDENCE", message: `${low} text region(s) on page ${page} have OCR confidence below ${LOW_OCR_CONFIDENCE}%. Review them.`, page }]
    : [];
}

export class ImageExtractor implements Extractor {
  readonly kinds = ["image"] as const;
  constructor(private ocr: OcrEngine = ocrEngine) {}
  async extract(input: Buffer, context: ExtractionContext): Promise<ExtractionResult> {
    const prepared = await prepareImageForOcr(input);
    context.signal.throwIfAborted();
    context.progress({ stage: "ocr", current: 0, total: 1, message: "Running local OCR" });
    const ocr = await this.ocr.recognize(prepared.png, context.signal, (fraction) =>
      context.progress({ stage: "ocr", current: Math.round(fraction * 100), total: 100, message: "Running local OCR" }),
    );
    const blocks = ocrBlocks(ocr.regions, "image_ocr", 1, prepared.scale);
    const result: ExtractionResult = {
      method: "ocr",
      blocks,
      pages: [{ number: 1, method: blocks.length ? "ocr" : "empty", characters: blocks.reduce((n, b) => n + b.text.length, 0), ocrConfidence: ocr.confidence }],
      pageCount: 1,
      metadata: { width: prepared.width, height: prepared.height, ocrEngine: "Tesseract (local)", ocrLanguages: this.ocr.languages.join("+") },
      warnings: ocrWarnings(ocr.regions, 1),
      unsupportedContent: [],
      formattingLoss: ["Text was recognised from pixels: headings, tables and styling are not reconstructed."],
    };
    if (!blocks.length) result.warnings.push({ code: "OCR_NO_TEXT", message: "OCR found no readable text in the image." });
    return result;
  }
}
