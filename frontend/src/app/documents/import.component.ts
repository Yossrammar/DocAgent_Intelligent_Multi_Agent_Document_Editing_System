import { Component, OnDestroy, computed, effect, inject, signal } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpEventType } from "@angular/common/http";
import { RouterLink } from "@angular/router";
import type { Subscription } from "rxjs";
import {
  LucideDynamicIcon,
  LucideCloudUpload,
  LucideFileText,
  LucidePenLine,
  LucideX,
  LucideCheck,
  LucideBan,
  LucideRotateCw,
  LucideArrowUpRight,
  LucideTriangleAlert,
  LucideCopy,
  LucideShieldCheck,
  LucideArrowLeft,
  LucideLoaderCircle,
} from "@lucide/angular";
import { DocumentsService } from "./documents.service";
import type { DocRecord, DuplicateInfo, ProcessingStatus } from "./documents.models";
import { ACCEPT, MAX_FILE_MB, MAX_TEXT_CHARS, SUPPORTED_FORMATS, bytes, countWords, isActive, statusText } from "./format";

type Stage = "uploading" | ProcessingStatus;
interface Step {
  id: Stage;
  label: string;
}

@Component({
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, LucideDynamicIcon],
  template: `
    <section class="page-heading">
      <div>
        <a class="back-link" routerLink="/documents"><svg [lucideIcon]="i.ArrowLeft" [size]="15" /> Documents</a>
        <div class="eyebrow">NEW DOCUMENT</div>
        <h1>Import a document<span class="title-dot">.</span></h1>
        <p>Text is extracted and structured on this machine. Nothing is sent to AI providers.</p>
      </div>
    </section>

    <div class="import-tabs" role="tablist" aria-label="Import mode">
      <button role="tab" id="tab-upload" aria-controls="panel-upload" [attr.aria-selected]="mode() === 'upload'" [class.active]="mode() === 'upload'" (click)="setMode('upload')" [disabled]="working()">
        <svg [lucideIcon]="i.CloudUpload" [size]="17" /> Upload a file
      </button>
      <button role="tab" id="tab-text" aria-controls="panel-text" [attr.aria-selected]="mode() === 'text'" [class.active]="mode() === 'text'" (click)="setMode('text')" [disabled]="working()">
        <svg [lucideIcon]="i.PenLine" [size]="17" /> Paste or write text
      </button>
    </div>

    <div class="import-layout">
      <section class="import-panel">
        @if (mode() === "upload") {
          <div id="panel-upload" role="tabpanel" aria-labelledby="tab-upload">
            @if (!file()) {
              <div class="dropzone" [class.dragging]="dragging()" (dragover)="onDragOver($event)" (dragleave)="dragging.set(false)" (drop)="onDrop($event)">
                <div class="drop-orb"><svg [lucideIcon]="i.CloudUpload" [size]="34" /></div>
                <h2>Drop a document here</h2>
                <p>or choose it from your computer</p>
                <label class="primary-button file-button">
                  Browse files
                  <input type="file" [accept]="accept" (change)="onPick($event)" aria-describedby="format-help" />
                </label>
                <p class="limit" id="format-help">Up to {{ maxMb }} MB · PDF, DOCX, TXT, MD, PNG, JPG/JPEG, WebP</p>
              </div>
            } @else {
              <div class="selected-file">
                <div class="doc-icon"><svg [lucideIcon]="i.FileText" [size]="22" /></div>
                <div class="doc-main">
                  <h3 [title]="file()!.name">{{ file()!.name }}</h3>
                  <p class="doc-file">{{ bytes(file()!.size) }} · {{ file()!.type || "unknown type" }}</p>
                </div>
                @if (!working() && !docId()) {
                  <button class="icon-action" (click)="reset()" aria-label="Remove selected file"><svg [lucideIcon]="i.X" [size]="17" /></button>
                }
              </div>
              @if (!docId() && !working()) {
                <label class="field"><span>Title <small>(optional — defaults to the file name)</small></span>
                  <input [(ngModel)]="title" maxlength="200" placeholder="e.g. Annual report 2026" />
                </label>
                <button class="primary-button wide" (click)="startUpload()"><svg [lucideIcon]="i.CloudUpload" [size]="17" /> Import and extract</button>
              }
            }
          </div>
        } @else {
          <div id="panel-text" role="tabpanel" aria-labelledby="tab-text">
            <label class="field"><span>Document title</span>
              <input [(ngModel)]="textTitle" maxlength="200" placeholder="e.g. Meeting notes — December" [disabled]="working() || !!docId()" />
            </label>
            <label class="field"><span>Content <small>— Markdown headings (#), lists (-) and tables are recognised</small></span>
              <textarea class="text-editor" [ngModel]="text()" (ngModelChange)="text.set($event)" [disabled]="working() || !!docId()" placeholder="Paste or write your document here…" spellcheck="true"></textarea>
            </label>
            <div class="text-meta">
              <span>{{ words().toLocaleString() }} words · {{ text().length.toLocaleString() }} characters</span>
              @if (text().length > maxChars) { <span class="danger">Limit: {{ maxChars.toLocaleString() }} characters</span> }
            </div>
            @if (!docId()) {
              <div class="row-actions">
                <button class="secondary-button" (click)="text.set('')" [disabled]="!text() || working()"><svg [lucideIcon]="i.X" [size]="16" /> Clear text</button>
                <button class="primary-button" (click)="createText()" [disabled]="working()"><svg [lucideIcon]="i.Check" [size]="17" /> Create document</button>
              </div>
            }
          </div>
        }

        @if (formError()) { <p class="form-error" role="alert">{{ formError() }}</p> }

        @if (duplicate(); as dup) {
          <div class="duplicate-card" role="alert">
            <svg [lucideIcon]="i.Copy" [size]="20" />
            <div>
              <b>This exact document is already in your library</b>
              <p>“{{ dup.title }}” — imported {{ dup.createdAt | date: "MMM d, y · HH:mm" }}. Identical SHA-256 fingerprint.</p>
              <div class="row-actions">
                <a class="secondary-button" [routerLink]="dup.status === 'completed' ? ['/studio', dup.id] : ['/documents']">Open existing</a>
                <button class="primary-button" (click)="importCopy()">Import a new copy</button>
              </div>
            </div>
          </div>
        }

        @if (stage(); as current) {
          <div class="pipeline" aria-live="polite">
            <div class="pipeline-head">
              <b>{{ headline() }}</b>
              <span>{{ message() }}</span>
            </div>
            <div class="progress" [class.indeterminate]="percent() === null && isRunning()" [class.done]="current === 'completed'" [class.failed]="current === 'failed' || current === 'cancelled'"
              role="progressbar" [attr.aria-valuenow]="percent()" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="headline()">
              <i [style.width.%]="current === 'completed' ? 100 : percent()"></i>
            </div>
            <ol class="steps">
              @for (step of steps(); track step.id; let n = $index) {
                <li [class.done]="stepState(n) === 'done'" [class.current]="stepState(n) === 'current'" [class.failed]="stepState(n) === 'failed'">
                  <span class="dot">
                    @if (stepState(n) === "done") { <svg [lucideIcon]="i.Check" [size]="12" /> }
                    @else if (stepState(n) === "current" && isRunning()) { <svg [lucideIcon]="i.Loader" [size]="12" class="spinning" /> }
                  </span>{{ step.label }}
                </li>
              }
            </ol>
            @if (current === "completed" && doc(); as d) {
              <div class="result-summary">
                <span><b>{{ d.stats?.words?.toLocaleString() ?? 0 }}</b> words</span>
                <span><b>{{ d.stats?.blocks ?? 0 }}</b> blocks</span>
                @if (d.pageCount) { <span><b>{{ d.pageCount }}</b> pages</span> }
                @if (d.quality?.ocrMeanConfidence !== undefined) { <span><b>{{ d.quality?.ocrMeanConfidence }}%</b> mean OCR confidence</span> }
              </div>
              @if (d.quality && !d.quality.readable) {
                <p class="form-error">No readable text was found in this file.</p>
              }
              @if (d.warnings?.length) {
                <ul class="warning-list">
                  @for (w of d.warnings; track $index) { <li><svg [lucideIcon]="i.TriangleAlert" [size]="14" /> {{ w.message }}</li> }
                </ul>
              }
            }
            <div class="row-actions">
              @if (isRunning()) {
                <button class="secondary-button" (click)="cancel()"><svg [lucideIcon]="i.Ban" [size]="16" /> Cancel</button>
              }
              @if (current === "failed" || current === "cancelled") {
                @if (docId()) { <button class="primary-button" (click)="retry()"><svg [lucideIcon]="i.RotateCw" [size]="16" /> Retry extraction</button> }
                @else { <button class="primary-button" (click)="mode() === 'upload' ? startUpload() : createText()"><svg [lucideIcon]="i.RotateCw" [size]="16" /> Try again</button> }
              }
              @if (current === "completed") {
                <a class="primary-button" [routerLink]="['/studio', docId()]"><svg [lucideIcon]="i.ArrowUpRight" [size]="16" /> Open in Document Studio</a>
              }
              @if (!isRunning()) {
                <button class="secondary-button" (click)="reset()">Import another document</button>
              }
            </div>
          </div>
        }
      </section>

      <aside class="import-side">
        <h2>Supported formats</h2>
        <ul class="format-list">
          @for (f of formats; track f.label) { <li><b>{{ f.label }}</b><span>{{ f.detail }}</span></li> }
        </ul>
        <div class="side-note">
          <svg [lucideIcon]="i.ShieldCheck" [size]="18" />
          <p>Files are checked by their binary signature, stored under random identifiers and never executed. OCR runs locally with Tesseract (French + English).</p>
        </div>
        <p class="side-small">Maximum {{ maxMb }} MB per file. Scanned PDFs: up to 15 pages are OCR’d.</p>
      </aside>
    </div>
  `,
})
export class ImportComponent implements OnDestroy {
  private docs = inject(DocumentsService);
  i = { CloudUpload: LucideCloudUpload, FileText: LucideFileText, PenLine: LucidePenLine, X: LucideX, Check: LucideCheck, Ban: LucideBan, RotateCw: LucideRotateCw, ArrowUpRight: LucideArrowUpRight, TriangleAlert: LucideTriangleAlert, Copy: LucideCopy, ShieldCheck: LucideShieldCheck, ArrowLeft: LucideArrowLeft, Loader: LucideLoaderCircle };
  accept = ACCEPT;
  maxMb = MAX_FILE_MB;
  maxChars = MAX_TEXT_CHARS;
  formats = SUPPORTED_FORMATS;
  bytes = bytes;

  mode = signal<"upload" | "text">("upload");
  file = signal<File | null>(null);
  dragging = signal(false);
  title = "";
  textTitle = "";
  text = signal("");
  formError = signal("");
  duplicate = signal<DuplicateInfo | null>(null);
  uploadPercent = signal<number | null>(null);
  localStage = signal<Stage | null>(null);
  docId = signal<string | null>(null);
  doc = signal<DocRecord | null>(null);
  private upload?: Subscription;

  /** Real stage: browser-side for upload/validation, backend events afterwards. */
  stage = computed<Stage | null>(() => {
    const id = this.docId();
    const live = id ? this.docs.live()[id] : undefined;
    return live?.status ?? this.doc()?.status ?? this.localStage();
  });
  working = computed(() => {
    const s = this.stage();
    return s === "uploading" || (!!s && isActive(s as ProcessingStatus));
  });
  isRunning = this.working;
  words = computed(() => countWords(this.text()));
  steps = computed<Step[]>(() => {
    const kind = this.doc()?.kind;
    const ocr = this.mode() === "upload" && (kind === "image" || kind === "pdf" || /\.(pdf|png|jpe?g|webp)$/i.test(this.file()?.name ?? ""));
    return [
      ...(this.mode() === "upload" ? [{ id: "uploading" as Stage, label: "Uploading" }] : []),
      { id: "validating", label: "Validating" },
      { id: "queued", label: "Queued" },
      { id: "extracting", label: "Extracting" },
      ...(ocr ? [{ id: "ocr" as Stage, label: "OCR (if needed)" }] : []),
      { id: "structuring", label: "Structuring" },
      { id: "saving", label: "Saving" },
      { id: "completed", label: "Completed" },
    ];
  });
  percent = computed(() => {
    const s = this.stage();
    if (s === "uploading") return this.uploadPercent();
    const id = this.docId();
    const p = id ? this.docs.live()[id]?.progress : undefined;
    return p && s && isActive(s as ProcessingStatus) ? Math.round((p.current / Math.max(1, p.total)) * 100) : null;
  });
  message = computed(() => {
    const s = this.stage();
    const id = this.docId();
    const live = id ? this.docs.live()[id] : undefined;
    if (s === "uploading") return this.uploadPercent() === null ? "Sending file…" : `${this.uploadPercent()}% sent`;
    if (s === "validating") return "Checking size, type and file signature";
    if (s === "failed") return live?.error?.message ?? this.doc()?.error?.message ?? this.formError() ?? "Extraction failed";
    return live?.message ?? this.doc()?.stageMessage ?? "";
  });
  headline = computed(() => {
    const s = this.stage();
    return s === "uploading" ? "Uploading" : s ? statusText(s as ProcessingStatus) : "";
  });

  /** Last running stage, so a failure is shown on the step where it happened. */
  private lastActive: Stage = "validating";
  constructor() {
    effect(() => {
      const s = this.stage();
      if (s === "uploading" || (s && isActive(s as ProcessingStatus))) this.lastActive = s;
    });
  }
  ngOnDestroy() {
    this.upload?.unsubscribe();
    clearInterval(this.statusPoll);
  }

  setMode(mode: "upload" | "text") {
    this.mode.set(mode);
    this.formError.set("");
    this.duplicate.set(null);
  }
  stepState(index: number): "done" | "current" | "pending" | "failed" {
    const s = this.stage();
    if (!s) return "pending";
    const steps = this.steps();
    if (s === "completed") return "done";
    let at = steps.findIndex((st) => st.id === s);
    if (s === "failed" || s === "cancelled") {
      at = Math.max(0, steps.findIndex((st) => st.id === this.lastActive));
      return index < at ? "done" : index === at ? "failed" : "pending";
    }
    if (at < 0) return "pending";
    return index < at ? "done" : index === at ? "current" : "pending";
  }
  onDragOver(event: DragEvent) {
    event.preventDefault();
    this.dragging.set(true);
  }
  onDrop(event: DragEvent) {
    event.preventDefault();
    this.dragging.set(false);
    const files = event.dataTransfer?.files;
    if (files?.length !== 1) return this.formError.set("Drop exactly one file.");
    this.select(files[0]);
  }
  onPick(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files?.[0]) this.select(input.files[0]);
    input.value = "";
  }
  private select(file: File) {
    this.formError.set("");
    this.duplicate.set(null);
    const ext = file.name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
    if (!ACCEPT.split(",").includes(ext)) return this.formError.set(`“${ext || file.name}” is not supported. Use PDF, DOCX, TXT, MD, PNG, JPG/JPEG or WebP.`);
    if (!file.size) return this.formError.set("This file is empty.");
    if (file.size > MAX_FILE_MB * 1024 * 1024) return this.formError.set(`This file is ${bytes(file.size)}; the limit is ${MAX_FILE_MB} MB.`);
    this.file.set(file);
  }

  startUpload(allowDuplicate = false) {
    const file = this.file();
    if (!file) return;
    this.formError.set("");
    this.duplicate.set(null);
    this.docId.set(null);
    this.doc.set(null);
    this.localStage.set("uploading");
    this.uploadPercent.set(0);
    this.upload = this.docs.upload(file, { title: this.title.trim() || undefined, allowDuplicate }).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.UploadProgress) {
          const pct = event.total ? Math.round((event.loaded / event.total) * 100) : null;
          this.uploadPercent.set(pct);
          // All bytes sent: the server is now genuinely validating the file.
          if (pct === 100) this.localStage.set("validating");
        } else if (event.type === HttpEventType.Response && event.body) this.track(event.body.document);
      },
      error: (e) => this.fail(e),
    });
  }
  importCopy() {
    if (this.mode() === "upload") this.startUpload(true);
    else void this.createText(true);
  }
  async createText(allowDuplicate = false) {
    this.formError.set("");
    this.duplicate.set(null);
    if (!this.textTitle.trim()) return this.formError.set("Give the document a title.");
    if (!this.text().trim()) return this.formError.set("The document is empty. Paste or write some text.");
    if (this.text().length > MAX_TEXT_CHARS) return this.formError.set(`Text is limited to ${MAX_TEXT_CHARS.toLocaleString()} characters.`);
    this.localStage.set("validating");
    try {
      const { document } = await this.docs.createText(this.textTitle.trim(), this.text(), allowDuplicate);
      this.track(document);
    } catch (e) {
      this.fail(e);
    }
  }
  private statusPoll?: ReturnType<typeof setInterval>;
  private track(document: DocRecord) {
    this.docId.set(document.id);
    this.doc.set(document);
    this.localStage.set(null);
    // Socket events drive the UI; a slow poll covers any missed event.
    clearInterval(this.statusPoll);
    this.statusPoll = setInterval(() => void this.refresh(), 2500);
    void this.refresh();
  }
  private async refresh() {
    const id = this.docId();
    if (!id) return;
    const live = this.docs.live()[id];
    try {
      if (!live || !isActive(live.status) || !this.doc() || isActive(this.doc()!.status)) {
        const { document } = await this.docs.get(id);
        this.doc.set(document);
        if (!isActive(document.status)) {
          clearInterval(this.statusPoll);
          this.docs.live.update((all) => ({ ...all, [id]: { id, status: document.status, message: document.stageMessage, error: document.error, at: document.updatedAt } }));
        }
      }
    } catch {
      /* transient: next poll retries */
    }
  }
  private fail(error: unknown) {
    const dup = DocumentsService.duplicate(error);
    this.localStage.set(dup ? null : "failed");
    if (dup) this.duplicate.set(dup);
    else this.formError.set(DocumentsService.message(error));
  }
  async cancel() {
    if (this.localStage() === "uploading" || (this.localStage() === "validating" && !this.docId())) {
      this.upload?.unsubscribe();
      this.localStage.set("cancelled");
      return;
    }
    const id = this.docId();
    if (id)
      try {
        await this.docs.cancel(id);
      } catch (e) {
        this.formError.set(DocumentsService.message(e));
      }
  }
  async retry() {
    const id = this.docId();
    if (!id) return;
    this.formError.set("");
    try {
      await this.docs.retry(id);
      this.docs.live.update((all) => ({ ...all, [id]: { id, status: "queued", message: "Waiting for an extraction slot", at: new Date().toISOString() } }));
      this.track({ ...(this.doc() as DocRecord), status: "queued" });
    } catch (e) {
      this.formError.set(DocumentsService.message(e));
    }
  }
  reset() {
    const created = !!this.docId();
    this.upload?.unsubscribe();
    clearInterval(this.statusPoll);
    this.file.set(null);
    this.docId.set(null);
    this.doc.set(null);
    this.localStage.set(null);
    this.uploadPercent.set(null);
    this.formError.set("");
    this.duplicate.set(null);
    this.title = "";
    if (created) {
      this.textTitle = "";
      this.text.set("");
    }
  }
}
