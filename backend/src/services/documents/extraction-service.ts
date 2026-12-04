import { AppError } from "../../utils/errors.js";
import type { DocumentKind, ExtractionContext, ExtractionResult, Extractor } from "../../types/documents.js";
import { DocxExtractor } from "./extractors/docx-extractor.js";
import { ImageExtractor } from "./extractors/image-extractor.js";
import { PdfExtractor } from "./extractors/pdf-extractor.js";
import { DirectTextExtractor, MarkdownExtractor, PlainTextExtractor } from "./extractors/text-extractors.js";

/**
 * Central registry: one extractor per document kind. New formats only need a
 * class implementing Extractor and one registration line.
 */
export class DocumentExtractionService {
  private registry = new Map<DocumentKind, Extractor>();
  constructor(extractors: Extractor[] = [new PdfExtractor(), new DocxExtractor(), new PlainTextExtractor(), new MarkdownExtractor(), new ImageExtractor(), new DirectTextExtractor()]) {
    for (const extractor of extractors) for (const kind of extractor.kinds) this.registry.set(kind, extractor);
  }
  select(kind: DocumentKind) {
    const extractor = this.registry.get(kind);
    if (!extractor) throw new AppError("UNSUPPORTED_TYPE", "No extractor is registered for this document type.", 415);
    return extractor;
  }
  extract(kind: DocumentKind, input: Buffer, context: ExtractionContext): Promise<ExtractionResult> {
    return this.select(kind).extract(input, context);
  }
}
