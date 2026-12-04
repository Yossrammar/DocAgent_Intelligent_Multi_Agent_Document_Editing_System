import { copyFile, mkdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createWorker, OEM, type Worker } from "tesseract.js";
import { backendRoot, env } from "../../../config/env.js";
import { logger } from "../../../utils/logger.js";
import type { Region } from "../../../types/documents.js";
import { collapse } from "../structure.js";

export interface OcrRegion {
  text: string;
  confidence: number;
  region: Region;
}
export interface OcrResult {
  regions: OcrRegion[];
  confidence: number;
}

const require = createRequire(import.meta.url);

/**
 * Local Tesseract (WASM) OCR. Language data is read from the
 * @tesseract.js-data npm packages: nothing is downloaded and no image ever
 * leaves the machine. One worker, jobs serialized; idle workers are released.
 */
export class OcrEngine {
  private worker?: Promise<Worker>;
  private chain: Promise<unknown> = Promise.resolve();
  private idle?: NodeJS.Timeout;
  private onProgress?: (fraction: number) => void;
  readonly languages = env.DOC_OCR_LANGUAGES.split("+");

  /** Copies the bundled traineddata (npm packages) into one local folder once. */
  private async languagePath() {
    const target = join(backendRoot, ".data", "tessdata");
    await mkdir(target, { recursive: true });
    for (const code of this.languages) {
      const file = join(target, `${code}.traineddata.gz`);
      if (await stat(file).then(() => true, () => false)) continue;
      const root = dirname(require.resolve(`@tesseract.js-data/${code}/package.json`));
      await copyFile(join(root, "4.0.0_best_int", `${code}.traineddata.gz`), file);
    }
    return target;
  }
  private getWorker() {
    this.worker ??= this.languagePath().then((langPath) =>
      createWorker(this.languages, OEM.LSTM_ONLY, {
        langPath,
        gzip: true,
        cacheMethod: "none",
        logger: (m) => {
          if (m.status === "recognizing text") this.onProgress?.(m.progress);
        },
        errorHandler: () => logger.warn({ event: "ocr_worker_error" }),
      }),
    );
    return this.worker;
  }
  async terminate() {
    const worker = this.worker;
    this.worker = undefined;
    if (this.idle) clearTimeout(this.idle);
    if (worker) await (await worker.catch(() => undefined))?.terminate().catch(() => undefined);
  }

  recognize(image: Buffer, signal: AbortSignal, onProgress?: (fraction: number) => void): Promise<OcrResult> {
    const job = this.chain.then(async () => {
      signal.throwIfAborted();
      if (this.idle) clearTimeout(this.idle);
      this.onProgress = onProgress;
      const worker = await this.getWorker();
      let abort: (() => void) | undefined;
      const aborted = new Promise<never>((_, reject) => {
        abort = () => {
          // Tesseract cannot cancel mid-page: terminate the worker instead.
          void this.terminate();
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
      });
      try {
        const { data } = await Promise.race([
          worker.recognize(image, {}, { text: true, blocks: true }),
          aborted,
        ]);
        const regions: OcrRegion[] = [];
        for (const block of data.blocks ?? [])
          for (const paragraph of block.paragraphs) {
            const text = collapse(paragraph.text);
            if (!/[\p{L}\p{N}]/u.test(text)) continue;
            regions.push({
              text,
              confidence: Math.round(paragraph.confidence * 10) / 10,
              region: paragraph.bbox,
            });
          }
        return { regions, confidence: Math.round(data.confidence * 10) / 10 };
      } finally {
        signal.removeEventListener("abort", abort as () => void);
        this.onProgress = undefined;
        this.idle = setTimeout(() => void this.terminate(), 60000);
        this.idle.unref();
      }
    });
    this.chain = job.catch(() => undefined);
    return job;
  }
}

export const ocrEngine = new OcrEngine();
