export type DocumentKind = "pdf" | "docx" | "txt" | "markdown" | "image" | "text_input";
export type ProcessingStatus =
  | "validating"
  | "queued"
  | "extracting"
  | "ocr"
  | "structuring"
  | "saving"
  | "completed"
  | "failed"
  | "cancelled";
export type BlockType = "heading" | "paragraph" | "list_item" | "table" | "caption" | "unknown";

export interface SourceRef {
  origin: string;
  page?: number;
  paragraph?: number;
  section?: number;
  blockIndex?: number;
  line?: number;
  region?: { x0: number; y0: number; x1: number; y1: number };
  label: string;
}
export interface DocumentBlock {
  id: string;
  type: BlockType;
  text: string;
  order: number;
  level?: number;
  ordered?: boolean;
  marker?: string;
  page?: number;
  parentId?: string;
  source: SourceRef;
  ocrConfidence?: number;
  table?: { rows: string[][] };
  status: "extracted" | "edited" | "new";
  originId?: string;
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
  disclaimer: string;
}
export interface DocRecord {
  id: string;
  title: string;
  originalName: string;
  kind: DocumentKind;
  mimeType: string;
  extension: string;
  size: number;
  checksum: string;
  status: ProcessingStatus;
  stageMessage?: string;
  progress?: { current: number; total: number };
  error?: { code: string; message: string };
  extractionMethod?: "native" | "ocr" | "hybrid" | "direct_input";
  language?: { code: string; method: string };
  pageCount?: number;
  pages?: { number: number; method: string; characters: number; ocrConfidence?: number; width?: number; height?: number }[];
  stats?: DocumentStats;
  warnings?: { code: string; message: string; page?: number }[];
  quality?: QualityReport;
  metadata?: Record<string, string | number | boolean>;
  version: number;
  attempts: number;
  duplicateOf?: string;
  processing?: { queuedAt?: string; startedAt?: string; completedAt?: string; durationMs?: number };
  createdAt: string;
  updatedAt: string;
  editedAt?: string;
}
export interface DocumentPage {
  items: DocRecord[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  /** Library-wide counts by status (independent of the current filters). */
  counts: { all: number; completed: number; processing: number; failed: number; cancelled: number };
}
export interface DocumentDetail {
  document: DocRecord;
  content: { originalText: string; currentText: string; previewHtml: string | null } | null;
}
export interface StatusEvent {
  id: string;
  status: ProcessingStatus;
  message?: string;
  progress?: { current: number; total: number };
  error?: { code: string; message: string };
  at: string;
}
export interface DuplicateInfo {
  id: string;
  title: string;
  status: ProcessingStatus;
  createdAt: string;
}
