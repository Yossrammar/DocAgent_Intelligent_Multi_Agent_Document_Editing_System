import type { DocumentKind, ProcessingStatus } from "./documents.models";

export const ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp";
export const MAX_FILE_MB = 15;
export const MAX_TEXT_CHARS = 1_000_000;
export const SUPPORTED_FORMATS = [
  { label: "PDF", detail: "text + scanned (OCR)" },
  { label: "DOCX", detail: "Word documents" },
  { label: "TXT", detail: "plain text" },
  { label: "MD", detail: "Markdown" },
  { label: "PNG", detail: "OCR" },
  { label: "JPG / JPEG", detail: "OCR" },
  { label: "WebP", detail: "OCR" },
];

export const ACTIVE: ProcessingStatus[] = ["validating", "queued", "extracting", "ocr", "structuring", "saving"];
export const isActive = (s: ProcessingStatus) => ACTIVE.includes(s);

const STATUS: Record<ProcessingStatus, string> = {
  validating: "Validating",
  queued: "Queued",
  extracting: "Extracting",
  ocr: "Running OCR",
  structuring: "Structuring",
  saving: "Saving",
  completed: "Ready",
  failed: "Failed",
  cancelled: "Cancelled",
};
export const statusText = (s: ProcessingStatus) => STATUS[s] ?? s;
export const statusTone = (s: ProcessingStatus) =>
  s === "completed" ? "online" : s === "failed" ? "danger" : s === "cancelled" ? "neutral" : "warning";

const KIND: Record<DocumentKind, string> = {
  pdf: "PDF",
  docx: "DOCX",
  txt: "TXT",
  markdown: "Markdown",
  image: "Image",
  text_input: "Text",
};
export const kindText = (k: DocumentKind) => KIND[k] ?? k;

const METHOD: Record<string, string> = {
  native: "Native text extraction",
  ocr: "OCR (local Tesseract)",
  hybrid: "Native text + OCR",
  direct_input: "Direct text input",
};
export const methodText = (m?: string) => (m ? (METHOD[m] ?? m) : "—");

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
export const countWords = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
export const languageText = (code?: string) => (code === "fr" ? "French" : code === "en" ? "English" : "Not determined");
