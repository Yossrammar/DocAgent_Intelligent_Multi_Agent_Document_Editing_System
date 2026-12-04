import { z } from "zod";
import { env } from "../config/env.js";
import { DOCUMENT_KINDS } from "../types/documents.js";

const title = z.string().trim().min(1, "Title is required.").max(200);
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).default(false);

export const textDocumentSchema = z
  .object({
    title,
    content: z.string().max(env.DOC_MAX_TEXT_CHARS).refine((v) => v.trim().length > 0, "Content is required."),
    allowDuplicate: flag,
  })
  .strict();

export const uploadFieldsSchema = z
  .object({ title: z.string().trim().max(200).optional(), allowDuplicate: flag })
  .strict();

export const listSchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    kind: z.enum(DOCUMENT_KINDS).optional(),
    status: z.enum(["processing", "completed", "failed", "cancelled"]).optional(),
    sort: z.enum(["createdAt", "updatedAt", "title", "size"]).default("createdAt"),
    order: z.enum(["asc", "desc"]).default("desc"),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(12),
  })
  .strict();

export const renameSchema = z.object({ title }).strict();

export const contentSchema = z.union([
  z.object({ baseVersion: z.number().int().min(1), content: z.string().max(env.DOC_MAX_TEXT_CHARS) }).strict(),
  z.object({ baseVersion: z.number().int().min(1), restoreOriginal: z.literal(true) }).strict(),
]);

export const blocksQuerySchema = z.object({ version: z.enum(["current", "original"]).default("current") }).strict();
/** PDF page number in a URL segment (1–9999). */
export const pageParamSchema = z
  .string()
  .regex(/^[1-9]\d{0,3}$/, "Invalid page number.")
  .transform(Number);
export const originalQuerySchema = z.object({ download: z.enum(["1", "true", "0", "false"]).optional() }).strict();
