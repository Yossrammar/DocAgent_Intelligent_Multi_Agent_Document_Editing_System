// Shared contracts for Phase 2 document ingestion. These shapes are the
// boundary future agents (Phase 3) and the Digital Twin (Phase 4) build on:
// every block keeps a stable id and an honest source reference.

export const DOCUMENT_KINDS = [
  "pdf",
  "docx",
  "txt",
  "markdown",
  "image",
  "text_input",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const BLOCK_TYPES = [
  "heading",
  "paragraph",
  "list_item",
  "table",
  "caption",
  "unknown",
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

export const ACTIVE_STAGES = [
  "validating",
  "queued",
  "extracting",
  "ocr",
  "structuring",
  "saving",
] as const;
export const PROCESSING_STATUSES = [
  ...ACTIVE_STAGES,
  "completed",
  "failed",
  "cancelled",
] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

/** native = text layer / file text; ocr = Tesseract; hybrid = both in one file. */
export type ExtractionMethod = "native" | "ocr" | "hybrid" | "direct_input";

export type SourceOrigin =
  | "pdf_text"
  | "pdf_ocr"
  | "docx"
  | "txt"
  | "markdown"
  | "image_ocr"
  | "text_input"
  | "user_edit";

export interface Region {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Where a block came from. Only fields the format can actually provide are
 * set: no page numbers for DOCX/TXT, no regions for native text.
 */
export interface SourceRef {
  origin: SourceOrigin;
  page?: number;
  /** 1-based paragraph/region index within the page (PDF, OCR). */
  paragraph?: number;
  /** 1-based count of headings seen before the block (DOCX/Markdown). */
  section?: number;
  /** 1-based block index within the whole source. */
  blockIndex?: number;
  /** 1-based starting line (TXT/Markdown/direct input). */
  line?: number;
  /** OCR region in rendered-pixel coordinates. */
  region?: Region;
  label: string;
}

export interface RawBlock {
  type: BlockType;
  text: string;
  level?: number;
  ordered?: boolean;
  marker?: string;
  page?: number;
  table?: { rows: string[][] };
  source: SourceRef;
  ocrConfidence?: number;
}

export interface DocumentBlock extends RawBlock {
  id: string;
  order: number;
  parentId?: string;
  /** extracted = untouched; edited = derived from an original block; new = user-created. */
  status: "extracted" | "edited" | "new";
  /** The original extraction block this one derives from (edited blocks). */
  originId?: string;
}

export interface ExtractionWarning {
  code: string;
  message: string;
  page?: number;
}

export interface PageInfo {
  number: number;
  method: "native" | "ocr" | "empty" | "skipped";
  characters: number;
  ocrConfidence?: number;
  /** Page size in PDF points (PDF only), used to place OCR regions on page previews. */
  width?: number;
  height?: number;
}

export interface ExtractionResult {
  method: ExtractionMethod;
  blocks: RawBlock[];
  pages: PageInfo[];
  pageCount?: number;
  metadata: Record<string, string | number | boolean>;
  warnings: ExtractionWarning[];
  unsupportedContent: string[];
  formattingLoss: string[];
  /** Sanitized HTML preview (DOCX only). */
  previewHtml?: string;
}

export interface ExtractionContext {
  signal: AbortSignal;
  fileName: string;
  /** Report a real pipeline stage / determinate progress when known. */
  progress(update: {
    stage?: "extracting" | "ocr";
    current?: number;
    total?: number;
    message?: string;
  }): void;
}

export interface Extractor {
  readonly kinds: readonly DocumentKind[];
  extract(input: Buffer, context: ExtractionContext): Promise<ExtractionResult>;
}

export interface DocumentStats {
  words: number;
  characters: number;
  charactersNoSpaces: number;
  paragraphs: number;
  headings: number;
  listItems: number;
  tables: number;
  blocks: number;
  pages?: number;
  ocrPages: number;
  readingMinutes: number;
}

export interface QualityReport {
  readable: boolean;
  emptyPages: number[];
  ocrPages: number[];
  ocrMeanConfidence?: number;
  lowConfidenceBlocks: { blockId: string; page?: number; confidence: number }[];
  tablesToReview: string[];
  unsupportedContent: string[];
  formattingLoss: string[];
  ocrWarnings: string[];
  /** Always shown: quality of extraction is not factual accuracy. */
  disclaimer: string;
}
