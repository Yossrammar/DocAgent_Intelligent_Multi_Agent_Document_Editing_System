import { createCanvas, loadImage } from "@napi-rs/canvas";
import { env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";

/** Reads width/height from PNG, JPEG or WebP headers without decoding pixels. */
export function imageDimensions(b: Buffer): { width: number; height: number } | undefined {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47)
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) return undefined;
      const marker = b[o + 1];
      const length = b.readUInt16BE(o + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
      o += 2 + length;
    }
    return undefined;
  }
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const chunk = b.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === "VP8L") {
      const bits = b.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  return undefined;
}

/**
 * Decodes an image locally and prepares an OCR-friendly PNG: flattened on
 * white, small images upscaled, very large images downscaled.
 */
export async function prepareImageForOcr(buffer: Buffer) {
  const size = imageDimensions(buffer);
  if (!size || !size.width || !size.height)
    throw new AppError("MALFORMED_FILE", "The image header is invalid or unsupported.", 422);
  if (size.width * size.height > env.DOC_MAX_IMAGE_PIXELS)
    throw new AppError("IMAGE_TOO_LARGE", `The image exceeds ${Math.round(env.DOC_MAX_IMAGE_PIXELS / 1e6)} megapixels.`, 413);
  let image;
  try {
    image = await loadImage(buffer);
  } catch {
    throw new AppError("MALFORMED_FILE", "The image could not be decoded. It may be corrupted.", 422);
  }
  const longest = Math.max(image.width, image.height);
  const scale = longest < 1200 ? Math.min(3, 1600 / longest) : longest > 3500 ? 3500 / longest : 1;
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { png: canvas.toBuffer("image/png"), width: image.width, height: image.height, scale };
}
