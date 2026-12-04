import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { env } from "../config/env.js";
import { AppError } from "../utils/errors.js";
import { documents } from "../services/documents/document-service.js";
import {
  blocksQuerySchema,
  contentSchema,
  listSchema,
  originalQuerySchema,
  pageParamSchema,
  renameSchema,
  textDocumentSchema,
  uploadFieldsSchema,
} from "../schemas/documents.js";

export const documentsRouter = Router();

const limiter = (limit: number, message: string) =>
  rateLimit({
    windowMs: 60000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message, state: "rate_limited" } },
  });
const importLimit = limiter(20, "Too many imports. Wait a minute.");
const writeLimit = limiter(60, "Too many document changes. Wait a minute.");

// Memory storage: the file is validated before anything touches the disk.
const upload = multer({
  storage: multer.memoryStorage(),
  // Browsers send UTF-8 filenames without an explicit charset.
  defParamCharset: "utf8",
  limits: { fileSize: env.DOC_MAX_FILE_MB * 1024 * 1024, files: 1, fields: 4, fieldSize: 1024, parts: 6, headerPairs: 50 },
});
function receiveFile(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError)
      return next(
        error.code === "LIMIT_FILE_SIZE"
          ? new AppError("FILE_TOO_LARGE", `Files are limited to ${env.DOC_MAX_FILE_MB} MB.`, 413)
          : new AppError("INVALID_UPLOAD", "Send exactly one file in the 'file' field.", 400),
      );
    next(new AppError("INVALID_UPLOAD", "The upload could not be read.", 400));
  });
}

const id = (req: Request) => String(req.params.id);

documentsRouter.post("/upload", importLimit, receiveFile, async (req, res) => {
  if (!req.file) throw new AppError("INVALID_UPLOAD", "Send exactly one file in the 'file' field.", 400);
  const fields = uploadFieldsSchema.parse(req.body ?? {});
  const document = await documents.createFromUpload({
    buffer: req.file.buffer,
    originalName: req.file.originalname,
    title: fields.title,
    allowDuplicate: fields.allowDuplicate,
  });
  res.status(202).json({ document });
});

documentsRouter.post("/text", importLimit, async (req, res) => {
  const input = textDocumentSchema.parse(req.body);
  res.status(202).json({ document: await documents.createFromText(input) });
});

documentsRouter.get("/", async (req, res) => {
  res.json(await documents.list(listSchema.parse(req.query)));
});

documentsRouter.get("/:id", async (req, res) => {
  res.json(await documents.get(id(req)));
});

documentsRouter.get("/:id/status", async (req, res) => {
  res.json(await documents.status(id(req)));
});

documentsRouter.get("/:id/blocks", async (req, res) => {
  res.json(await documents.blocks(id(req), blocksQuerySchema.parse(req.query).version));
});

const INLINE = new Set(["pdf", "image", "txt", "markdown", "text_input"]);
documentsRouter.get("/:id/original", async (req, res) => {
  const query = originalQuerySchema.parse(req.query);
  const file = await documents.original(id(req));
  const download = query.download === "1" || query.download === "true" || !INLINE.has(file.kind);
  // Text is always served as text/plain so Markdown/HTML can never render as a page.
  const type = ["txt", "markdown", "text_input"].includes(file.kind) ? "text/plain; charset=utf-8" : file.mimeType;
  const ascii = file.originalName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  res.setHeader("Content-Type", type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.send(file.data);
});

// PDF pages rendered to PNG on the server: the browser never parses the untrusted
// PDF, and previews keep working where browser download managers intercept PDFs.
documentsRouter.get("/:id/pages/:page/image", async (req, res) => {
  const page = pageParamSchema.parse(req.params.page);
  const png = await documents.pageImage(id(req), page);
  res.setHeader("Content-Type", "image/png");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(png);
});

documentsRouter.patch("/:id", writeLimit, async (req, res) => {
  res.json({ document: await documents.rename(id(req), renameSchema.parse(req.body).title) });
});

documentsRouter.put("/:id/content", writeLimit, async (req, res) => {
  res.json(await documents.saveContent(id(req), contentSchema.parse(req.body)));
});

documentsRouter.post("/:id/retry", importLimit, async (req, res) => {
  res.status(202).json(await documents.retry(id(req)));
});

documentsRouter.post("/:id/cancel", writeLimit, async (req, res) => {
  res.json(await documents.cancel(id(req)));
});

documentsRouter.delete("/:id", writeLimit, async (req, res) => {
  await documents.remove(id(req));
  res.status(204).end();
});
