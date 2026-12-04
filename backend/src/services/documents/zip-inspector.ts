import { inflateRawSync } from "node:zlib";
import { AppError } from "../../utils/errors.js";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const invalid = () =>
  new AppError(
    "MALFORMED_FILE",
    "The DOCX archive is malformed and cannot be processed safely.",
    422,
  );

/**
 * Reads the ZIP central directory WITHOUT inflating anything, so archive
 * expansion limits (zip-bomb protection) are enforced before Mammoth runs.
 */
export function listZipEntries(buffer: Buffer): ZipEntry[] {
  const min = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--)
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw invalid();
  const count = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff)
    throw new AppError(
      "UNSUPPORTED_ARCHIVE",
      "ZIP64 DOCX archives are not supported.",
      422,
    );
  if (offset + size > buffer.length) throw invalid();
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50)
      throw invalid();
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extra = buffer.readUInt16LE(offset + 30);
    const comment = buffer.readUInt16LE(offset + 32);
    entries.push({
      method: buffer.readUInt16LE(offset + 10),
      compressedSize: buffer.readUInt32LE(offset + 20),
      uncompressedSize: buffer.readUInt32LE(offset + 24),
      localHeaderOffset: buffer.readUInt32LE(offset + 42),
      name: buffer.toString("utf8", offset + 46, offset + 46 + nameLength),
    });
    offset += 46 + nameLength + extra + comment;
  }
  return entries;
}

export function assertSafeDocxArchive(
  entries: ZipEntry[],
  limits: { maxUncompressedBytes: number; maxEntries: number },
) {
  if (entries.length > limits.maxEntries)
    throw new AppError(
      "ARCHIVE_LIMIT",
      "The DOCX contains too many internal files.",
      422,
    );
  let total = 0;
  for (const entry of entries) {
    total += entry.uncompressedSize;
    const ratio = entry.uncompressedSize / Math.max(1, entry.compressedSize);
    if (entry.name.includes("..") || entry.name.startsWith("/"))
      throw invalid();
    if (ratio > 200 && entry.uncompressedSize > 1_000_000)
      throw new AppError(
        "ARCHIVE_LIMIT",
        "The DOCX has a suspicious compression ratio and was rejected.",
        422,
      );
  }
  if (total > limits.maxUncompressedBytes)
    throw new AppError(
      "ARCHIVE_LIMIT",
      "The DOCX expands beyond the allowed uncompressed size.",
      422,
    );
  if (!entries.some((e) => e.name === "word/document.xml"))
    throw new AppError(
      "SIGNATURE_MISMATCH",
      "The file is a ZIP archive but not a Word document.",
      415,
    );
}

/** Reads one small entry (e.g. docProps/core.xml) with a hard output cap. */
export function readZipEntry(
  buffer: Buffer,
  entry: ZipEntry,
  maxBytes = 256_000,
): string | undefined {
  if (entry.uncompressedSize > maxBytes) return undefined;
  const o = entry.localHeaderOffset;
  if (o + 30 > buffer.length || buffer.readUInt32LE(o) !== 0x04034b50)
    return undefined;
  const start =
    o + 30 + buffer.readUInt16LE(o + 26) + buffer.readUInt16LE(o + 28);
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data.toString("utf8");
  if (entry.method !== 8) return undefined;
  try {
    return inflateRawSync(data, { maxOutputLength: maxBytes }).toString("utf8");
  } catch {
    return undefined;
  }
}
