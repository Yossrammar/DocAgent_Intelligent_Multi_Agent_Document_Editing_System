import { fileTypeFromBuffer } from "file-type";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import type { DocumentKind } from "../../types/documents.js";
import { assertSafeDocxArchive, listZipEntries } from "./zip-inspector.js";

export interface ValidatedFile {
  kind: DocumentKind;
  mimeType: string;
  extension: "pdf" | "docx" | "txt" | "md" | "png" | "jpg" | "webp";
}

export const SUPPORTED_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".markdown",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
] as const;

const BY_SIGNATURE: Record<
  string,
  { kind: DocumentKind; mime: string; ext: ValidatedFile["extension"]; allowed: string[] }
> = {
  pdf: { kind: "pdf", mime: "application/pdf", ext: "pdf", allowed: ["pdf"] },
  docx: {
    kind: "docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
    allowed: ["docx"],
  },
  png: { kind: "image", mime: "image/png", ext: "png", allowed: ["png"] },
  jpg: { kind: "image", mime: "image/jpeg", ext: "jpg", allowed: ["jpg", "jpeg"] },
  webp: { kind: "image", mime: "image/webp", ext: "webp", allowed: ["webp"] },
};

/** Keeps a display-only name: no path components, control or reserved characters. */
export function sanitizeFileName(name: string) {
  const base = (name.split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+/, "")
    .trim();
  return (base || "document").slice(0, 180);
}

export function extensionOf(name: string) {
  const match = /\.([a-z0-9]{1,10})$/i.exec(name);
  return match ? match[1].toLowerCase() : "";
}

/**
 * Validates and decodes plain text. UTF-8 is required; a strictly valid
 * Windows-1252 fallback is accepted with a warning. Binary content is refused.
 */
export function decodeText(buffer: Buffer): { text: string; encoding: string } {
  if (buffer.includes(0))
    throw new AppError(
      "SIGNATURE_MISMATCH",
      "The file contains binary data and is not a text document.",
      415,
    );
  let text: string;
  let encoding = "utf-8";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    text = new TextDecoder("windows-1252").decode(buffer);
    encoding = "windows-1252";
  }
  text = text.replace(/^﻿/, "");
  const control = text.match(/[\u0001-\u0008\u000e-\u001f\u007f]/g)?.length ?? 0;
  if (control > Math.max(5, text.length * 0.01))
    throw new AppError(
      "SIGNATURE_MISMATCH",
      "The file does not look like readable text.",
      415,
    );
  return { text, encoding };
}

export async function validateUpload(
  buffer: Buffer,
  originalName: string,
): Promise<ValidatedFile> {
  if (!buffer.length)
    throw new AppError("EMPTY_FILE", "The uploaded file is empty.", 400);
  if (buffer.length > env.DOC_MAX_FILE_MB * 1024 * 1024)
    throw new AppError(
      "FILE_TOO_LARGE",
      `Files are limited to ${env.DOC_MAX_FILE_MB} MB.`,
      413,
    );
  const extension = extensionOf(originalName);
  if (!SUPPORTED_EXTENSIONS.includes(`.${extension}` as (typeof SUPPORTED_EXTENSIONS)[number]))
    throw new AppError(
      "UNSUPPORTED_TYPE",
      `Unsupported file type. Accepted: ${SUPPORTED_EXTENSIONS.join(", ")}.`,
      415,
    );
  const detected = await fileTypeFromBuffer(buffer);
  if (detected) {
    const rule = BY_SIGNATURE[detected.ext];
    if (!rule)
      throw new AppError(
        "SIGNATURE_MISMATCH",
        `The file content (${detected.ext}) does not match a supported format.`,
        415,
      );
    if (!rule.allowed.includes(extension))
      throw new AppError(
        "SIGNATURE_MISMATCH",
        `The file extension .${extension} does not match its actual content (${detected.ext}).`,
        415,
      );
    if (rule.kind === "docx")
      assertSafeDocxArchive(listZipEntries(buffer), {
        maxUncompressedBytes: env.DOC_DOCX_MAX_UNCOMPRESSED_MB * 1024 * 1024,
        maxEntries: env.DOC_DOCX_MAX_ENTRIES,
      });
    return { kind: rule.kind, mimeType: rule.mime, extension: rule.ext };
  }
  // No binary signature: only plain-text formats are acceptable here.
  if (extension === "txt" || extension === "md" || extension === "markdown") {
    const { text } = decodeText(buffer);
    if (!text.trim())
      throw new AppError("EMPTY_DOCUMENT", "The document contains no text.", 400);
    return extension === "txt"
      ? { kind: "txt", mimeType: "text/plain", extension: "txt" }
      : { kind: "markdown", mimeType: "text/markdown", extension: "md" };
  }
  throw new AppError(
    "SIGNATURE_MISMATCH",
    `The file content does not match the .${extension} format.`,
    415,
  );
}
