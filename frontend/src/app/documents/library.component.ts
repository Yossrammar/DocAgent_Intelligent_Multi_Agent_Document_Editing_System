import { Component, ElementRef, OnDestroy, computed, effect, inject, signal, untracked, viewChild } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { Router, RouterLink } from "@angular/router";
import {
  LucideDynamicIcon,
  LucideFileText,
  LucideFileImage,
  LucideFileCode,
  LucideFileType,
  LucidePenLine,
  LucideSearch,
  LucideLayoutGrid,
  LucideList,
  LucideTrash2,
  LucidePencil,
  LucideDownload,
  LucideRotateCw,
  LucideBan,
  LucideFilePlus,
  LucideArrowUpRight,
  LucideTriangleAlert,
  LucideChevronLeft,
  LucideChevronRight,
  LucideX,
} from "@lucide/angular";
import { DocumentsService } from "./documents.service";
import type { DocRecord, DocumentKind, ProcessingStatus } from "./documents.models";
import { bytes, isActive, kindText, statusText, statusTone } from "./format";

export const KIND_ICONS = {
  pdf: LucideFileType,
  docx: LucideFileText,
  txt: LucideFileText,
  markdown: LucideFileCode,
  image: LucideFileImage,
  text_input: LucidePenLine,
} as const;

@Component({
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, LucideDynamicIcon],
  template: `
    <section class="page-heading">
      <div>
        <div class="eyebrow">DOCUMENT LIBRARY</div>
        <h1>Documents<span class="title-dot">.</span></h1>
        <p>Every import, extracted locally and traceable to its source.</p>
      </div>
      <a class="primary-button" routerLink="/documents/import"><svg [lucideIcon]="i.FilePlus" [size]="17" /> Import document</a>
    </section>

    <section class="lib-overview" aria-label="Library overview">
      @for (m of overviewItems(); track m.label) {
        <button class="lib-stat" [class.active]="status === m.filter" (click)="setStatus(m.filter)" [attr.aria-pressed]="status === m.filter">
          <span>{{ m.label }}</span><strong>{{ m.value ?? "—" }}</strong>
        </button>
      }
    </section>

    <section class="lib-toolbar" aria-label="Search and filters">
      <label class="lib-search">
        <svg [lucideIcon]="i.Search" [size]="17" aria-hidden="true" />
        <span class="sr-only">Search documents</span>
        <input type="search" placeholder="Search by title or file name" [ngModel]="query" (ngModelChange)="onSearch($event)" />
      </label>
      <label class="lib-select"><span class="sr-only">File type</span>
        <select [(ngModel)]="kind" (ngModelChange)="reload(1)">
          <option value="">All types</option>
          <option value="pdf">PDF</option><option value="docx">DOCX</option><option value="txt">TXT</option>
          <option value="markdown">Markdown</option><option value="image">Images</option><option value="text_input">Direct text</option>
        </select>
      </label>
      <label class="lib-select"><span class="sr-only">Extraction status</span>
        <select [(ngModel)]="status" (ngModelChange)="reload(1)">
          <option value="">All statuses</option><option value="completed">Ready</option><option value="processing">Processing</option>
          <option value="failed">Failed</option><option value="cancelled">Cancelled</option>
        </select>
      </label>
      <label class="lib-select"><span class="sr-only">Sort</span>
        <select [(ngModel)]="sort" (ngModelChange)="reload(1)">
          <option value="createdAt:desc">Newest first</option><option value="createdAt:asc">Oldest first</option>
          <option value="updatedAt:desc">Recently modified</option><option value="title:asc">Title A–Z</option>
        </select>
      </label>
      <div class="view-toggle" role="group" aria-label="Display mode">
        <button [class.active]="view() === 'grid'" (click)="setView('grid')" aria-label="Grid view" [attr.aria-pressed]="view() === 'grid'"><svg [lucideIcon]="i.LayoutGrid" [size]="17" /></button>
        <button [class.active]="view() === 'list'" (click)="setView('list')" aria-label="List view" [attr.aria-pressed]="view() === 'list'"><svg [lucideIcon]="i.List" [size]="17" /></button>
      </div>
    </section>

    @if (error()) {
      <div class="state-card error" role="alert">
        <svg [lucideIcon]="i.TriangleAlert" [size]="22" />
        <div><b>Documents could not be loaded</b><p>{{ error() }}</p></div>
        <button class="secondary-button" (click)="reload()">Try again</button>
      </div>
    } @else if (loading() && !items().length) {
      <div class="doc-collection" [class.list]="view() === 'list'" aria-busy="true" aria-label="Loading documents">
        @for (s of skeletons; track s) {
          <div class="doc-card skeleton"><i></i><i></i><i></i></div>
        }
      </div>
    } @else if (!items().length) {
      <div class="empty-state">
        <div class="empty-orb"><svg [lucideIcon]="filtered() ? i.Search : i.FilePlus" [size]="30" /></div>
        @if (filtered()) {
          <h2>No document matches these filters</h2>
          <p>Try another search term or clear the filters.</p>
          <button class="secondary-button" (click)="clearFilters()"><svg [lucideIcon]="i.X" [size]="16" /> Clear filters</button>
        } @else {
          <h2>Your library is waiting for its first document</h2>
          <p>Import a PDF, Word file, scan or image, or paste text. Extraction runs locally and nothing is sent to AI providers.</p>
          <a class="primary-button" routerLink="/documents/import"><svg [lucideIcon]="i.FilePlus" [size]="17" /> Import a document</a>
        }
      </div>
    } @else {
      <div class="doc-collection" [class.list]="view() === 'list'" [attr.aria-busy]="loading()">
        @for (doc of items(); track doc.id) {
          @let st = liveStatus(doc);
          <article class="doc-card" [class.processing]="isActive(st)">
            <div class="doc-icon" [attr.data-kind]="doc.kind"><svg [lucideIcon]="kindIcon(doc.kind)" [size]="22" /></div>
            <div class="doc-main">
              <h3>
                @if (st === "completed") {
                  <a [routerLink]="['/studio', doc.id]">{{ doc.title }}</a>
                } @else {
                  {{ doc.title }}
                }
              </h3>
              <p class="doc-file" [title]="doc.originalName">{{ doc.originalName }}</p>
              <div class="doc-meta">
                <span>{{ kindText(doc.kind) }}</span><span>{{ bytes(doc.size) }}</span>
                @if (doc.stats) { <span>{{ doc.stats.words.toLocaleString() }} words</span> }
                @if (doc.pageCount) { <span>{{ doc.pageCount }} page{{ doc.pageCount > 1 ? "s" : "" }}</span> }
                <span>{{ doc.createdAt | date: "MMM d, y · HH:mm" }}</span>
              </div>
            </div>
            <div class="doc-status">
              <span class="badge" [class]="'badge ' + statusTone(st)"><span></span>{{ statusText(st) }}</span>
              @if (isActive(st)) {
                @let p = liveProgress(doc);
                <div class="stage-line">{{ liveMessage(doc) }}</div>
                <div class="progress" [class.indeterminate]="!p" role="progressbar" [attr.aria-label]="statusText(st)"
                  [attr.aria-valuenow]="p ? percent(p) : null" aria-valuemin="0" aria-valuemax="100">
                  <i [style.width.%]="p ? percent(p) : null"></i>
                </div>
              } @else if (st === "failed") {
                <div class="stage-line danger">{{ liveError(doc) }}</div>
              } @else if (doc.warnings?.length) {
                <div class="stage-line warn">{{ doc.warnings!.length }} extraction warning{{ doc.warnings!.length > 1 ? "s" : "" }}</div>
              }
            </div>
            <div class="doc-actions">
              @if (st === "completed") {
                <a class="icon-action primary" [routerLink]="['/studio', doc.id]" aria-label="Open in Document Studio" title="Open"><svg [lucideIcon]="i.ArrowUpRight" [size]="17" /></a>
              }
              @if (st === "failed" || st === "cancelled") {
                <button class="icon-action" (click)="retry(doc)" aria-label="Retry extraction" title="Retry extraction"><svg [lucideIcon]="i.RotateCw" [size]="17" /></button>
              }
              @if (isActive(st)) {
                <button class="icon-action" (click)="cancel(doc)" aria-label="Cancel processing" title="Cancel processing"><svg [lucideIcon]="i.Ban" [size]="17" /></button>
              }
              <button class="icon-action" (click)="openRename(doc)" aria-label="Rename" title="Rename"><svg [lucideIcon]="i.Pencil" [size]="17" /></button>
              <a class="icon-action" [href]="docs.downloadUrl(doc.id)" download aria-label="Download original" title="Download original"><svg [lucideIcon]="i.Download" [size]="17" /></a>
              <button class="icon-action danger" (click)="openDelete(doc)" aria-label="Delete" title="Delete"><svg [lucideIcon]="i.Trash2" [size]="17" /></button>
            </div>
          </article>
        }
      </div>
      @if (pages() > 1) {
        <nav class="pager" aria-label="Pagination">
          <button class="secondary-button" [disabled]="page() <= 1" (click)="reload(page() - 1)"><svg [lucideIcon]="i.ChevronLeft" [size]="16" /> Previous</button>
          <span>Page {{ page() }} of {{ pages() }} · {{ total() }} documents</span>
          <button class="secondary-button" [disabled]="page() >= pages()" (click)="reload(page() + 1)">Next <svg [lucideIcon]="i.ChevronRight" [size]="16" /></button>
        </nav>
      }
    }
    @if (notice()) { <div class="toast" role="status">{{ notice() }}</div> }

    <dialog #renameDialog class="modal" (close)="target.set(null)" aria-labelledby="rename-title">
      <form method="dialog" (submit)="$event.preventDefault(); rename()">
        <h2 id="rename-title">Rename document</h2>
        <label class="field"><span>Title</span><input [(ngModel)]="newTitle" name="title" maxlength="200" required autofocus /></label>
        @if (dialogError()) { <p class="form-error" role="alert">{{ dialogError() }}</p> }
        <div class="modal-actions">
          <button type="button" class="secondary-button" (click)="renameDialog.close()">Cancel</button>
          <button type="submit" class="primary-button" [disabled]="!newTitle.trim() || busy()">Save title</button>
        </div>
      </form>
    </dialog>
    <dialog #deleteDialog class="modal" (close)="target.set(null)" aria-labelledby="delete-title">
      <h2 id="delete-title">Delete “{{ target()?.title }}”?</h2>
      <p>The document, its extracted content and its stored original file will be permanently removed. This cannot be undone.</p>
      @if (dialogError()) { <p class="form-error" role="alert">{{ dialogError() }}</p> }
      <div class="modal-actions">
        <button class="secondary-button" (click)="deleteDialog.close()">Keep document</button>
        <button class="danger-button" [disabled]="busy()" (click)="remove()"><svg [lucideIcon]="i.Trash2" [size]="16" /> Delete permanently</button>
      </div>
    </dialog>
  `,
})
export class LibraryComponent implements OnDestroy {
  readonly docs = inject(DocumentsService);
  private router = inject(Router);
  i = { Search: LucideSearch, LayoutGrid: LucideLayoutGrid, List: LucideList, Trash2: LucideTrash2, Pencil: LucidePencil, Download: LucideDownload, RotateCw: LucideRotateCw, Ban: LucideBan, FilePlus: LucideFilePlus, ArrowUpRight: LucideArrowUpRight, TriangleAlert: LucideTriangleAlert, ChevronLeft: LucideChevronLeft, ChevronRight: LucideChevronRight, X: LucideX };
  bytes = bytes;
  kindText = kindText;
  statusText = statusText;
  statusTone = statusTone;
  isActive = isActive;
  skeletons = [1, 2, 3, 4, 5, 6];

  query = "";
  kind = "";
  status = "";
  sort = "createdAt:desc";
  view = signal<"grid" | "list">((localStorage.getItem("docpulse.view") as "grid" | "list") || "grid");
  items = signal<DocRecord[]>([]);
  total = signal(0);
  page = signal(1);
  pages = signal(1);
  loading = signal(true);
  error = signal("");
  notice = signal("");
  overview = signal<Record<string, number | undefined>>({});
  target = signal<DocRecord | null>(null);
  newTitle = "";
  busy = signal(false);
  dialogError = signal("");
  renameDialog = viewChild.required<ElementRef<HTMLDialogElement>>("renameDialog");
  deleteDialog = viewChild.required<ElementRef<HTMLDialogElement>>("deleteDialog");
  filtered = computed(() => !!(this.query || this.kind || this.status) && !this.loading());
  overviewItems = computed(() => {
    const o = this.overview();
    return [
      { label: "All documents", value: o["all"], filter: "" },
      { label: "Ready", value: o["completed"], filter: "completed" },
      { label: "Processing", value: o["processing"], filter: "processing" },
      { label: "Failed", value: o["failed"], filter: "failed" },
    ];
  });
  private searchTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private noticeTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    void this.reload(1);
    // Live refresh when the backend reports a finished, edited or deleted document.
    let initial = true;
    effect(() => {
      this.docs.changes();
      if (initial) return void (initial = false);
      untracked(() => {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => void this.reload(this.page(), true), 400);
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.searchTimer);
    clearTimeout(this.refreshTimer);
    clearTimeout(this.noticeTimer);
  }

  async reload(page = this.page(), quiet = false) {
    if (!quiet) this.loading.set(true);
    const [sort, order] = this.sort.split(":");
    try {
      const result = await this.docs.list({ q: this.query.trim(), kind: this.kind, status: this.status, sort, order, page, limit: 12 });
      this.items.set(result.items);
      this.total.set(result.total);
      this.page.set(result.page);
      this.pages.set(result.pages);
      this.error.set("");
      this.overview.set(result.counts);
    } catch (e) {
      this.error.set(DocumentsService.message(e));
    } finally {
      this.loading.set(false);
    }
  }
  onSearch(value: string) {
    this.query = value;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.reload(1), 300);
  }
  setStatus(value: string) {
    this.status = value;
    void this.reload(1);
  }
  clearFilters() {
    this.query = "";
    this.kind = "";
    this.status = "";
    void this.reload(1);
  }
  setView(view: "grid" | "list") {
    this.view.set(view);
    localStorage.setItem("docpulse.view", view);
  }

  kindIcon(kind: DocumentKind) {
    return KIND_ICONS[kind];
  }
  liveStatus(doc: DocRecord): ProcessingStatus {
    const live = this.docs.live()[doc.id];
    return live && new Date(live.at) >= new Date(doc.updatedAt) ? live.status : doc.status;
  }
  liveProgress(doc: DocRecord) {
    const live = this.docs.live()[doc.id];
    return live ? live.progress : doc.progress;
  }
  liveMessage(doc: DocRecord) {
    return this.docs.live()[doc.id]?.message ?? doc.stageMessage ?? "Processing";
  }
  liveError(doc: DocRecord) {
    return this.docs.live()[doc.id]?.error?.message ?? doc.error?.message ?? "Extraction failed.";
  }
  percent(p: { current: number; total: number }) {
    return Math.round((p.current / Math.max(1, p.total)) * 100);
  }

  private flash(message: string) {
    this.notice.set(message);
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.notice.set(""), 3500);
  }
  async retry(doc: DocRecord) {
    try {
      await this.docs.retry(doc.id);
      this.flash(`Extraction of “${doc.title}” restarted.`);
      await this.reload(this.page(), true);
    } catch (e) {
      this.flash(DocumentsService.message(e));
    }
  }
  async cancel(doc: DocRecord) {
    try {
      await this.docs.cancel(doc.id);
      this.flash("Cancellation requested.");
    } catch (e) {
      this.flash(DocumentsService.message(e));
    }
  }
  openRename(doc: DocRecord) {
    this.target.set(doc);
    this.newTitle = doc.title;
    this.dialogError.set("");
    this.renameDialog().nativeElement.showModal();
  }
  async rename() {
    const doc = this.target();
    if (!doc || !this.newTitle.trim()) return;
    this.busy.set(true);
    try {
      await this.docs.rename(doc.id, this.newTitle.trim());
      this.renameDialog().nativeElement.close();
      this.flash("Title updated.");
      await this.reload(this.page(), true);
    } catch (e) {
      this.dialogError.set(DocumentsService.message(e));
    } finally {
      this.busy.set(false);
    }
  }
  openDelete(doc: DocRecord) {
    this.target.set(doc);
    this.dialogError.set("");
    this.deleteDialog().nativeElement.showModal();
  }
  async remove() {
    const doc = this.target();
    if (!doc) return;
    this.busy.set(true);
    try {
      await this.docs.remove(doc.id);
      this.deleteDialog().nativeElement.close();
      this.flash(`“${doc.title}” was deleted.`);
      await this.reload(this.items().length === 1 && this.page() > 1 ? this.page() - 1 : this.page(), true);
    } catch (e) {
      this.dialogError.set(DocumentsService.message(e));
    } finally {
      this.busy.set(false);
    }
  }
  open(doc: DocRecord) {
    void this.router.navigate(["/studio", doc.id]);
  }
}
