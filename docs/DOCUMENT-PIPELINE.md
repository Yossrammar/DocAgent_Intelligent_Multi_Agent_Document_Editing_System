# Document pipeline — Phase 2

How DocPulse AI turns an uploaded file or pasted text into a structured, traceable document. Everything runs **locally**: no document is ever sent to an AI provider or any other external service in Phase 2.

## Overview

```
upload / text ──► validate ──► store original ──► queue ──► extract ──► OCR (if needed) ──► structure ──► save ──► completed
                    │  413/415/400                    │ bounded       │ per-format          │ local Tesseract      │ IDs, sources    │ MongoDB
                    └─ rejected, nothing stored        │ concurrency   │ extractor           │ page budget          │ quality report  │ + Socket.IO
                                                       └─ cancel / timeout / retry at any stage ──► failed | cancelled
```

| Stage (`status`) | What really happens | Progress shown |
| --- | --- | --- |
| `uploading` | Browser → server transfer (client side only). | Real byte percentage from the HTTP upload. |
| `validating` | Size, extension, magic-byte signature, DOCX archive inspection, text decoding, SHA-256 fingerprint, duplicate lookup. | Indeterminate. |
| `queued` | Waiting for a free extraction slot (`DOC_PROCESSING_CONCURRENCY`). | Indeterminate. |
| `extracting` | Format-specific extractor reads the file. | `current/total` pages for PDFs, otherwise indeterminate. |
| `ocr` | Tesseract recognises rendered pages or images. | `current/total` OCR pages. |
| `structuring` | Block IDs, parent headings, statistics, language, quality report. | Indeterminate. |
| `saving` | MongoDB writes (metadata + content). | Indeterminate. |
| `completed` / `failed` / `cancelled` | Terminal states; `failed` carries `error.code` and a readable message. | — |

Events are emitted on Socket.IO as `document:status` (`{ id, status, message, progress?, at }`), plus `document:updated` and `document:deleted`. Progress is never invented: when no measurable quantity exists, the UI shows an indeterminate bar. The import page also polls `GET /api/documents/:id/status` every 2.5 s as a fallback when the socket is unavailable.

## Supported formats

| Format | Extractor | Method | Structure obtained | Source reference example |
| --- | --- | --- | --- | --- |
| PDF (text) | `PdfExtractor` (pdf.js, legacy build, no eval) | `native` | Lines → paragraphs; headings only when font size ≥ 1.2× body text; bullet/numbered lists; hyphenation joined. | `Page 2, paragraph 4` |
| PDF (scanned) | `PdfExtractor` → per-page OCR fallback | `ocr` / `hybrid` | OCR text regions per page. A page is OCR'd only if it has < `DOC_OCR_MIN_PAGE_CHARS` characters **and** contains images. | `OCR page 1, text region 2` |
| DOCX | `DocxExtractor` (mammoth + htmlparser2) | `native` | Word heading styles, lists (nested), tables, captions, core metadata. Images are counted, not embedded. | `Section 3, block 12` |
| TXT | `PlainTextExtractor` | `native` | Paragraphs and list items; **headings are never guessed**. | `Line 7, paragraph 3` |
| Markdown | `MarkdownExtractor` (marked lexer only) | `native` | Headings, lists, tables, paragraphs. Raw HTML is dropped; images and code blocks are reported as warnings. | `Line 12, section 2, block 5` |
| PNG / JPEG / WebP | `ImageExtractor` | `ocr` | OCR text regions with bounding boxes. | `OCR page 1, text region 1` |
| Direct text | `DirectTextExtractor` | `direct_input` | Markdown headings/lists if present, otherwise paragraphs. | `Direct text input, paragraph 5` |

DOCX files have no reliable page numbers, so the pipeline never fabricates them: DOCX sources use sections (counted from headings) and block numbers.

## OCR

- Engine: `tesseract.js` 7 (LSTM only) with the `eng` and `fra` "best_int" models from `@tesseract.js-data/*`, copied once to `backend/.data/tessdata`. No network download at runtime.
- One worker, jobs serialised, terminated after 60 s idle and immediately on cancel/timeout.
- Images are decoded with `@napi-rs/canvas`, checked against `DOC_MAX_IMAGE_PIXELS`, scaled to a 1600–3500 px working width, flattened on white.
- PDF pages are rendered with pdf.js onto `@napi-rs/canvas`.
- At most `DOC_MAX_OCR_PAGES` pages are OCR'd per document; remaining pages are marked `skipped` with a warning.
- **Confidence values come only from Tesseract** (per region and mean). Regions below 60 % are flagged "low OCR confidence" and linked from the Studio overview.

## Data model (MongoDB)

Two collections keep every document far below the 16 MB BSON limit (text is capped by `DOC_MAX_TEXT_CHARS`, original files live in storage, not in MongoDB):

- **`documents`**: metadata only: title, original name, kind, MIME type, size, SHA-256 checksum, status/stage/progress/error, extraction method, language, pages (`native | ocr | empty | skipped`), statistics, warnings, quality report, file metadata, `version`, `attempts`, processing timestamps, `duplicateOf`. `storageKey` is `select: false` and never leaves the server.
- **`documentcontents`** (one per document):
  - `originalText`, `originalBlocks`, `previewHtml` — **immutable** (Mongoose `immutable` + a pre-update hook that rejects changes).
  - `currentText`, `currentBlocks` — the editable version.

### Blocks

```ts
{ id, order, type: "heading" | "paragraph" | "list_item" | "table" | "caption" | "unknown",
  text, level?, ordered?, table?: { rows }, page?, parentId?, ocrConfidence?,
  source: { origin, page?, paragraph?, section?, blockIndex?, line?, region?, label },
  status: "extracted" | "edited" | "new", originId? }
```

- Extracted block IDs are deterministic: `b_` + the first 12 hex characters of `sha256(checksum:order:type:text)`.
- `parentId` links each block to its nearest preceding heading of a higher level.

## Editing and traceability

The Studio edits a Markdown-like serialisation (`#` headings, `-` / `1.` lists, `|` tables). On save (`PUT /api/documents/:id/content` with `baseVersion`):

1. The text is re-parsed into blocks.
2. Each new block is matched against the previous version:
   - an identical text match keeps the **same ID and source**;
   - otherwise, a similar block (bigram Dice > 0.45 within ±25 positions) keeps its ID and source and becomes `status: "edited"` with `originId`;
   - anything else is a **new block** with a fresh random `n_…` ID and source `User edit, block N`.
3. `version` increments. A stale `baseVersion` returns `409 VERSION_CONFLICT` and nothing is overwritten.
4. `restoreOriginal: true` copies the immutable original back to the current version.

## Duplicates

Every import is fingerprinted with SHA-256 (file bytes, or normalised text for direct input). If the fingerprint exists, the API answers `409 DUPLICATE_DOCUMENT` with `details.duplicate = { id, title, status, createdAt }`. The UI then offers **Open existing** or **Import a new copy**; the copy is created only with `allowDuplicate=true` and records `duplicateOf`. Nothing is ever overwritten silently.

## Extraction quality report

The report is deterministic and describes **how faithfully text was read from the file — not whether the content is factually accurate** (the Studio shows this disclaimer next to it). It lists:

- whether readable content was extracted, and the empty pages;
- OCR pages and Tesseract mean confidence;
- low-confidence regions (< 60 %) with links to their blocks;
- tables that may need review (ragged rows, empty cells);
- unsupported or ignored content (macros, embedded objects, images, forms, attachments, raw HTML).

No score or "accuracy" percentage is invented.

## Security controls

| Risk | Control |
| --- | --- |
| Oversized uploads | Multer limit `DOC_MAX_FILE_MB` (15 MB) → `413 FILE_TOO_LARGE`; JSON bodies limited per route. |
| Disguised files | Extension allow-list + magic-byte signature check (`file-type`) → `415 SIGNATURE_MISMATCH`; text must be valid UTF-8 / Windows-1252 without control characters. |
| Zip bombs / malicious DOCX | Central directory inspected before parsing: entry count, total uncompressed size, compression ratio; bounded inflate. |
| Huge PDFs / images | `DOC_MAX_PAGES`, `DOC_MAX_OCR_PAGES`, `DOC_MAX_IMAGE_PIXELS`, pdf.js `maxImageSize`. |
| Hung extraction | `DOC_EXTRACTION_TIMEOUT_MS` per job via `AbortSignal`; the OCR worker is terminated. |
| Content execution | Nothing is executed: pdf.js runs without eval, XFA or fonts; macros and embedded objects are reported only; Markdown HTML is dropped. |
| XSS in previews | DOCX preview HTML is sanitised with an allow-list (`sanitize-html`). Originals are served with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store`; text formats always as `text/plain`, DOCX always as an attachment. |
| Untrusted PDFs in the browser | The Studio never hands PDFs to the browser: pages are rendered to PNG on the server (`GET /api/documents/:id/pages/:n/image`, 2 concurrent renders, small LRU cache). |
| Path traversal | Files are stored under random UUID keys validated by regex and resolved inside the storage root; user file names are only metadata (sanitised). |
| Information leaks | API responses never contain storage keys or file-system paths. |
| Abuse | Rate limits: 20 imports/min, 60 writes/min, 120 API requests/min; Origin check on state-changing requests. |
| Leftovers | Temp files are written then renamed atomically; failed validation stores nothing; deleting a document removes its metadata, content and stored file. |
| Interrupted jobs | On startup, documents left in an active stage are marked `failed` (`INTERRUPTED`) and can be retried. |

## Configuration

All variables are optional (see `backend/.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `DOC_STORAGE_DIR` | `backend/.data/documents` | Local storage root for originals. |
| `DOC_MAX_FILE_MB` | `15` | Maximum upload size. |
| `DOC_MAX_PAGES` | `200` | Maximum PDF pages. |
| `DOC_MAX_OCR_PAGES` | `15` | Maximum OCR'd pages per document. |
| `DOC_OCR_LANGUAGES` | `eng+fra` | Tesseract languages (bundled: `eng`, `fra`). |
| `DOC_OCR_MIN_PAGE_CHARS` | `25` | Below this, an image-bearing PDF page is OCR'd. |
| `DOC_MAX_IMAGE_PIXELS` | `40000000` | Decoded image pixel limit. |
| `DOC_MAX_TEXT_CHARS` | `1000000` | Maximum extracted / pasted text. |
| `DOC_DOCX_MAX_UNCOMPRESSED_MB` | `100` | DOCX total uncompressed size. |
| `DOC_DOCX_MAX_ENTRIES` | `3000` | DOCX archive entry count. |
| `DOC_EXTRACTION_TIMEOUT_MS` | `180000` | Per-document extraction timeout. |
| `DOC_PROCESSING_CONCURRENCY` | `2` | Parallel extraction jobs. |
| `DOC_QUEUE_LIMIT` | `20` | Maximum queued jobs (`429 QUEUE_FULL` beyond). |

## Adding a format

1. Implement `Extractor` (`kinds`, `extract(buffer, context)`) in `backend/src/services/documents/extractors/`, returning `RawBlock`s with honest `source` labels, `pages`, `warnings` and `method`.
2. Register it in `extraction-service.ts`.
3. Add the extension and signature rule in `file-validation.ts` and the storage-key regex.
4. Add a fixture builder and tests in `backend/test/documents/`.

## Verification

```powershell
npm test                     # 67 offline tests: 63 backend (extractors, validation, API guards) + 4 frontend
npm start                    # in another terminal
npm run verify:documents     # 80 live checks against the running server + MongoDB Atlas
npm run samples              # writes synthetic demo files to .\samples
npm run check:documents-ui   # Chrome checks of Documents, Import and Studio (desktop + mobile)
```
