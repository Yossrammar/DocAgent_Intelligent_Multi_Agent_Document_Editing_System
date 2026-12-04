import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { backendRoot, env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { mongoose } from "../../config/database.js";
import { Readable } from "node:stream";

/**
 * Storage abstraction for original uploaded files. Only opaque keys leave this
 * module; filesystem paths are never exposed through the API. A cloud provider
 * (S3, GridFS…) can implement the same interface in a later phase.
 */
export interface StorageProvider {
  put(data: Buffer, extension: string): Promise<string>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|txt|md|png|jpg|webp)$/;

export class LocalFileStorage implements StorageProvider {
  readonly root: string;
  constructor(directory = env.DOC_STORAGE_DIR) {
    this.root = resolve(
      directory
        ? isAbsolute(directory)
          ? directory
          : join(backendRoot, directory)
        : join(backendRoot, ".data", "documents"),
    );
  }
  /** Validates the key format and guarantees the result stays inside root. */
  private path(key: string) {
    if (!KEY.test(key))
      throw new AppError("STORAGE_KEY_INVALID", "Invalid storage key.", 400);
    const full = resolve(this.root, key);
    const rel = relative(this.root, full);
    if (!rel || rel.startsWith("..") || rel.includes(sep) || isAbsolute(rel))
      throw new AppError("STORAGE_KEY_INVALID", "Invalid storage key.", 400);
    return full;
  }
  async put(data: Buffer, extension: string) {
    await mkdir(this.root, { recursive: true });
    const key = `${randomUUID()}.${extension}`;
    const target = this.path(key);
    // Write to a temporary sibling, then rename: no partial files on failure.
    const temp = join(this.root, `.tmp-${randomBytes(8).toString("hex")}`);
    try {
      await writeFile(temp, data, { flag: "wx", mode: 0o600 });
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    return key;
  }
  async get(key: string) {
    try {
      return await readFile(this.path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new AppError(
          "ORIGINAL_MISSING",
          "The original file is no longer available.",
          404,
        );
      throw error;
    }
  }
  async delete(key: string) {
    await unlink(this.path(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export class GridFSStorage implements StorageProvider {
  private bucket() {
    if (!mongoose.connection.db) throw new AppError("DATABASE_UNAVAILABLE", "Database unavailable.", 503);
    return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "originals" });
  }
  async put(data: Buffer, extension: string) {
    const key = `${randomUUID()}.${extension}`;
    await new Promise<void>((resolve, reject) => {
      const upload = this.bucket().openUploadStream(key);
      upload.on("finish", () => resolve());
      upload.on("error", reject);
      Readable.from(data).pipe(upload);
    });
    return key;
  }
  async get(key: string) {
    if (!KEY.test(key)) throw new AppError("STORAGE_KEY_INVALID", "Invalid storage key.", 400);
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of this.bucket().openDownloadStreamByName(key)) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks);
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT" || (error as Error).name === "MongoGridFSBucketError")
        throw new AppError("ORIGINAL_MISSING", "The original file is no longer available.", 404);
      throw error;
    }
  }
  async delete(key: string) {
    if (!KEY.test(key)) throw new AppError("STORAGE_KEY_INVALID", "Invalid storage key.", 400);
    const files = await this.bucket().find({ filename: key }).toArray();
    for (const file of files) await this.bucket().delete(file._id);
  }
}
