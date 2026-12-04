import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument, OPS, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("pdfjs-dist/package.json"));
const asset = (folder: string) => `${join(root, folder)}/`;

/**
 * Opens a PDF with PDF.js (v6 never uses eval) in a hardened configuration: no font-face
 * injection, no XFA, bounded image sizes. Content is parsed, never executed.
 */
export async function openPdf(input: Buffer, signal: AbortSignal): Promise<PDFDocumentProxy> {
  const task = getDocument({
    data: new Uint8Array(input),
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    stopAtErrors: false,
    maxImageSize: 50_000_000,
    standardFontDataUrl: asset("standard_fonts"),
    cMapUrl: asset("cmaps"),
    cMapPacked: true,
    wasmUrl: asset("wasm"),
    verbosity: 0,
  });
  const abort = () => void task.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > env.DOC_MAX_PAGES) {
      await doc.loadingTask.destroy();
      throw new AppError("PAGE_LIMIT", `The PDF has ${doc.numPages} pages; the limit is ${env.DOC_MAX_PAGES}.`, 422);
    }
    return doc;
  } catch (error) {
    if (error instanceof AppError) throw error;
    signal.throwIfAborted();
    const name = (error as Error).name;
    if (name === "PasswordException")
      throw new AppError("PDF_ENCRYPTED", "Password-protected PDFs are not supported.", 422);
    throw new AppError("MALFORMED_FILE", "The PDF could not be parsed. It may be corrupted.", 422);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

const IMAGE_OPS = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat]);
/** Page size in PDF points (rounded), for previews. */
export function pageSize(page: PDFPageProxy) {
  const v = page.getViewport({ scale: 1 });
  return { width: Math.round(v.width), height: Math.round(v.height) };
}

export async function pageHasImages(page: PDFPageProxy) {
  const ops = await page.getOperatorList();
  return ops.fnArray.some((fn) => IMAGE_OPS.has(fn));
}

/** Renders a page locally to PNG for OCR (~200–250 DPI, bounded size). */
export async function renderPage(page: PDFPageProxy, maxDimension = 2400) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(3, maxDimension / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as never, canvasContext: context as never, viewport }).promise;
  return { png: canvas.toBuffer("image/png"), scale };
}
