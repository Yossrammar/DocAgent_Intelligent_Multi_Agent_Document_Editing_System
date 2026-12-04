import { Component, ElementRef, OnDestroy, computed, effect, inject, input, signal, viewChild } from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { apiUrl } from "../api-origin";
import {
  LucideDynamicIcon,
  LucideArrowLeft,
  LucideSave,
  LucideUndo2,
  LucideListTree,
  LucideFileText,
  LucideEye,
  LucidePenLine,
  LucideTriangleAlert,
  LucideSparkles,
  LucideInfo,
  LucideDownload,
  LucideLayers,
  LucideShieldCheck,
  LucideCheck,
  LucideFilePlus,
  LucideArrowUpRight,
  LucideBot,
} from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { AnalysisPanelComponent } from "../analysis/analysis-panel.component";
import { TwinOverviewComponent } from "../twin/twin-overview.component";
import { ReviewPanelComponent } from "../workflow/review-panel.component";
import { AssistantPanelComponent } from "../workflow/assistant-panel.component";
import { FinalPanelComponent } from "../workflow/final-panel.component";
import type { DocRecord, DocumentBlock, DocumentDetail } from "../documents/documents.models";
import { bytes, kindText, languageText, methodText, statusText, statusTone, isActive } from "../documents/format";

type CenterTab = "extracted" | "original" | "edit" | "analysis" | "review" | "assistant" | "final";

@Component({
  selector: "app-studio",
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, LucideDynamicIcon, AnalysisPanelComponent, TwinOverviewComponent, ReviewPanelComponent, AssistantPanelComponent, FinalPanelComponent],
  template: `
    @if (!id()) {
      <section class="page-heading">
        <div>
          <div class="eyebrow">DOCUMENT STUDIO</div>
          <h1>Choose a document<span class="title-dot">.</span></h1>
          <p>Open an extracted document to explore its structure, sources and content.</p>
        </div>
        <a class="primary-button" routerLink="/documents/import"><svg [lucideIcon]="i.FilePlus" [size]="17" /> Import document</a>
      </section>
      @if (pickerLoading()) {
        <div class="doc-collection list" aria-busy="true">@for (s of [1, 2, 3]; track s) { <div class="doc-card skeleton"><i></i><i></i><i></i></div> }</div>
      } @else if (pickerError()) {
        <div class="state-card error" role="alert"><svg [lucideIcon]="i.Alert" [size]="22" /><div><b>Documents could not be loaded</b><p>{{ pickerError() }}</p></div></div>
      } @else if (!recent().length) {
        <div class="empty-state">
          <div class="empty-orb"><svg [lucideIcon]="i.FileText" [size]="30" /></div>
          <h2>No extracted document yet</h2>
          <p>Import a document first; it will open here once extraction is complete.</p>
          <a class="primary-button" routerLink="/documents/import">Import a document</a>
        </div>
      } @else {
        <div class="doc-collection list">
          @for (doc of recent(); track doc.id) {
            <a class="doc-card picker" [routerLink]="['/studio', doc.id]">
              <div class="doc-icon" [attr.data-kind]="doc.kind"><svg [lucideIcon]="i.FileText" [size]="22" /></div>
              <div class="doc-main"><h3>{{ doc.title }}</h3><p class="doc-file">{{ kindText(doc.kind) }} · {{ doc.stats?.words ?? 0 }} words · {{ doc.updatedAt | date: "MMM d, HH:mm" }}</p></div>
              <svg [lucideIcon]="i.ArrowUpRight" [size]="18" />
            </a>
          }
        </div>
      }
    } @else if (loadError()) {
      <div class="state-card error" role="alert">
        <svg [lucideIcon]="i.Alert" [size]="22" />
        <div><b>This document could not be opened</b><p>{{ loadError() }}</p></div>
        <a class="secondary-button" routerLink="/documents">Back to documents</a>
      </div>
    } @else if (!doc()) {
      <div class="studio-loading" aria-busy="true"><div class="doc-card skeleton"><i></i><i></i><i></i></div><div class="doc-card skeleton tall"><i></i><i></i><i></i></div></div>
    } @else {
      @let d = doc()!;
      <header class="studio-head">
        <div class="studio-title">
          <a class="back-link" routerLink="/documents"><svg [lucideIcon]="i.ArrowLeft" [size]="15" /> Documents</a>
          <h1>{{ d.title }}</h1>
          <div class="doc-meta">
            <span class="badge" [class]="'badge ' + statusTone(d.status)"><span></span>{{ statusText(d.status) }}</span>
            <span>{{ kindText(d.kind) }}</span><span>v{{ d.version }}</span>
            @if (d.editedAt) { <span>edited {{ d.editedAt | date: "MMM d, HH:mm" }}</span> }
            @if (dirty()) { <span class="unsaved" role="status"><i></i>Unsaved changes</span> }
          </div>
        </div>
        <div class="row-actions">
          <a class="secondary-button" [href]="docs.downloadUrl(d.id)" download><svg [lucideIcon]="i.Download" [size]="16" /> Original</a>
          <button class="primary-button" (click)="save()" [disabled]="!dirty() || saving()"><svg [lucideIcon]="i.Save" [size]="16" /> {{ saving() ? "Saving…" : "Save changes" }}</button>
        </div>
      </header>
      @if (d.status !== "completed") {
        <div class="state-card" role="status"><svg [lucideIcon]="i.Info" [size]="20" /><div><b>{{ statusText(d.status) }}</b><p>{{ d.error?.message ?? d.stageMessage ?? "This document is not ready yet." }}</p></div><a class="secondary-button" routerLink="/documents">Library</a></div>
      }
      @if (notice()) { <div class="toast" role="status">{{ notice() }}</div> }

      <div class="studio-tabs" role="tablist" aria-label="Studio panels">
        <button role="tab" [attr.aria-selected]="panel() === 'structure'" [class.active]="panel() === 'structure'" (click)="panel.set('structure')"><svg [lucideIcon]="i.ListTree" [size]="16" /> Structure</button>
        <button role="tab" [attr.aria-selected]="panel() === 'content'" [class.active]="panel() === 'content'" (click)="panel.set('content')"><svg [lucideIcon]="i.FileText" [size]="16" /> Content</button>
        <button role="tab" [attr.aria-selected]="panel() === 'overview'" [class.active]="panel() === 'overview'" (click)="panel.set('overview')"><svg [lucideIcon]="i.Info" [size]="16" /> Overview</button>
      </div>

      <div class="studio" [attr.data-panel]="panel()">
        <!-- LEFT: structure -->
        <aside class="studio-panel structure" aria-label="Document structure">
          <h2 class="panel-title">Contents</h2>
          @if (headings().length) {
            <ol class="toc">
              @for (h of headings(); track h.id) {
                <li [style.padding-left.px]="((h.level ?? 1) - 1) * 12"><button (click)="goTo(h.id)" [class.active]="activeId() === h.id">{{ h.text }}</button></li>
              }
            </ol>
          } @else {
            <p class="muted small">No headings were detected. Headings are only reported when the format provides them (styles, Markdown, font size).</p>
          }
          @if (pageNumbers().length) {
            <h2 class="panel-title">Pages</h2>
            <div class="page-chips">
              @for (p of pageNumbers(); track p) { <button (click)="goToPage(p)" [attr.aria-label]="'Go to page ' + p">{{ p }}</button> }
            </div>
          }
          <h2 class="panel-title">Blocks <small>{{ blocks().length }}</small></h2>
          <ol class="block-nav">
            @for (b of visibleNav(); track b.id) {
              <li><button (click)="goTo(b.id)" [class.active]="activeId() === b.id" [title]="b.source.label">
                <span class="bt" [attr.data-type]="b.type">{{ typeShort(b.type) }}</span><span class="bx">{{ b.text }}</span>
              </button></li>
            }
          </ol>
          @if (blocks().length > navLimit()) { <button class="secondary-button small" (click)="navLimit.set(navLimit() + 300)">Show more blocks</button> }
        </aside>

        <!-- CENTER: content -->
        <section class="studio-panel content" aria-label="Document content">
          <div class="center-tabs" role="tablist" aria-label="Content view">
            <button role="tab" [attr.aria-selected]="tab() === 'extracted'" [class.active]="tab() === 'extracted'" (click)="tab.set('extracted')"><svg [lucideIcon]="i.Layers" [size]="15" /> Extracted</button>
            <button role="tab" [attr.aria-selected]="tab() === 'original'" [class.active]="tab() === 'original'" (click)="openOriginal()"><svg [lucideIcon]="i.Eye" [size]="15" /> Original</button>
            <button role="tab" [attr.aria-selected]="tab() === 'edit'" [class.active]="tab() === 'edit'" (click)="tab.set('edit')" [disabled]="d.status !== 'completed'"><svg [lucideIcon]="i.PenLine" [size]="15" /> Edit</button>
            <button role="tab" [attr.aria-selected]="tab() === 'analysis'" [class.active]="tab() === 'analysis'" (click)="tab.set('analysis')" [disabled]="d.status !== 'completed'"><svg [lucideIcon]="i.Sparkles" [size]="15" /> AI analysis</button>
            <button role="tab" [attr.aria-selected]="tab() === 'review'" [class.active]="tab() === 'review'" (click)="tab.set('review')" [disabled]="d.status !== 'completed'"><svg [lucideIcon]="i.Check" [size]="15" /> Review</button>
            <button role="tab" [attr.aria-selected]="tab() === 'assistant'" [class.active]="tab() === 'assistant'" (click)="tab.set('assistant')" [disabled]="d.status !== 'completed'"><svg [lucideIcon]="i.Bot" [size]="15" /> Assistant</button>
            <button role="tab" [attr.aria-selected]="tab() === 'final'" [class.active]="tab() === 'final'" (click)="tab.set('final')" [disabled]="d.status !== 'completed'"><svg [lucideIcon]="i.Download" [size]="15" /> Final & export</button>
          </div>
          @if (d.status === "completed") {
            <!-- Kept mounted so the conversation survives jumping to a passage. -->
            <div [hidden]="tab() !== 'assistant'"><app-assistant-panel [documentId]="d.id" [blocks]="blocks()" [selectedBlockId]="activeId()" (jump)="goTo($event)" (proposalCreated)="flash('Proposal added to the Review tab — nothing changes until you approve it.')" /></div>
          }

          @if (tab() === "extracted") {
            <div class="view-switch" role="group" aria-label="Version">
              <button [class.active]="version() === 'current'" (click)="setVersion('current')" [attr.aria-pressed]="version() === 'current'">Current version</button>
              <button [class.active]="version() === 'original'" (click)="setVersion('original')" [attr.aria-pressed]="version() === 'original'">Original extraction <small>immutable</small></button>
            </div>
            <article class="reader">
              @for (b of shownBlocks(); track b.id; let n = $index) {
                @if (b.page && b.page !== shownBlocks()[n - 1]?.page) { <div class="page-divider">Page {{ b.page }}</div> }
                <div class="blk" [id]="'blk-' + b.id" [attr.data-type]="b.type" [class.flash]="activeId() === b.id" [class.edited]="b.status === 'edited'" [class.added]="b.status === 'new'" [class.low]="b.ocrConfidence !== undefined && b.ocrConfidence < 60" (click)="activeId.set(b.id)">
                  @switch (b.type) {
                    @case ("heading") { <div class="blk-h" [attr.data-level]="b.level ?? 1" role="heading" [attr.aria-level]="(b.level ?? 1) + 1">{{ b.text }}</div> }
                    @case ("list_item") { <div class="blk-li"><span>{{ b.ordered ? (b.marker ?? "•") : "•" }}</span>{{ b.text }}</div> }
                    @case ("table") {
                      <div class="table-wrap"><table>
                        @for (row of b.table?.rows ?? []; track $index; let r = $index) {
                          <tr>@for (c of row; track $index) { @if (r === 0) { <th>{{ c }}</th> } @else { <td>{{ c }}</td> } }</tr>
                        }
                      </table></div>
                    }
                    @case ("caption") { <p class="blk-caption">{{ b.text }}</p> }
                    @case ("unknown") { <pre class="blk-pre">{{ b.text }}</pre> }
                    @default { <p>{{ b.text }}</p> }
                  }
                  <div class="blk-source">
                    <span>{{ b.source.label }}</span>
                    @if (b.status === "edited") { <em class="tag edited">Edited</em> }
                    @if (b.status === "new") { <em class="tag added">New</em> }
                    @if (b.ocrConfidence !== undefined) { <em class="tag" [class.warn]="b.ocrConfidence < 60">OCR {{ b.ocrConfidence | number: "1.0-0" }}%</em> }
                    <code>{{ b.id }}</code>
                  </div>
                </div>
              } @empty {
                <p class="muted">No content blocks were extracted.</p>
              }
            </article>
          } @else if (tab() === "original") {
            <div class="original-view">
              @if (originalLoading()) { <div class="progress indeterminate"><i></i></div> }
              @if (originalError()) { <p class="form-error">{{ originalError() }}</p> }
              @switch (d.kind) {
                @case ("pdf") {
                  <!-- Pages are rendered to PNG by the server: the browser never parses the PDF. -->
                  <div class="pdf-pages">
                    @for (p of pdfPages(); track p.number) {
                      <figure class="pdf-page" [id]="'page-' + p.number">
                        <div class="image-preview" [style.aspect-ratio]="p.ratio">
                          <img [src]="pageImageUrl(p.number)" loading="lazy" decoding="async" [alt]="'Page ' + p.number + ' of the original PDF'" />
                          @for (b of p.regions; track b.id) {
                            <button class="ocr-box" [class.active]="activeId() === b.id" [style.left.%]="b.box.left" [style.top.%]="b.box.top" [style.width.%]="b.box.width" [style.height.%]="b.box.height" [attr.aria-label]="'Show ' + b.label" (click)="goTo(b.id)"></button>
                          }
                        </div>
                        <figcaption>Page {{ p.number }}{{ p.method === "ocr" ? " · OCR regions outlined" : p.method === "skipped" ? " · not OCR'd (page limit)" : "" }}</figcaption>
                      </figure>
                    }
                  </div>
                  @if (pdfPagesHidden()) { <p class="muted small">Showing the first {{ PDF_PREVIEW_PAGES }} pages. Download the original to see all {{ d.pageCount }} pages.</p> }
                }
                @case ("image") {
                  @if (originalRaw()) {
                    <div class="image-preview">
                      <img [src]="imageSrc()" alt="Original image" />
                      @for (b of ocrRegions(); track b.id) {
                        <button class="ocr-box" [class.active]="activeId() === b.id" [style.left.%]="b.box.left" [style.top.%]="b.box.top" [style.width.%]="b.box.width" [style.height.%]="b.box.height" [attr.aria-label]="'Show ' + b.label" (click)="goTo(b.id)"></button>
                      }
                    </div>
                    <p class="muted small">Outlined areas are OCR text regions. Select one to jump to its extracted block.</p>
                  }
                }
                @case ("docx") {
                  @if (preview()) { <div class="docx-preview" [innerHTML]="preview()"></div> } @else { <p class="muted">No formatted preview is available. Download the original file to view it.</p> }
                }
                @default { @if (originalText() !== null) { <pre class="raw-text">{{ originalText() }}</pre> } }
              }
            </div>
          } @else if (tab() === "analysis") {
            <app-analysis-panel [documentId]="d.id" (jump)="goTo($event)" />
          } @else if (tab() === "review") {
            @if (dirty()) { <div class="twin-banner warn" role="status"><svg [lucideIcon]="i.Alert" [size]="18" /><div>You have unsaved manual edits. Save or discard them before approving proposals.</div></div> }
            <app-review-panel [documentId]="d.id" [version]="d.version" [blocks]="blocks()" [locked]="dirty()" (changed)="refresh()" (jump)="goTo($event)" (reanalyze)="tab.set('analysis')" />
          } @else if (tab() === "assistant") {
          } @else if (tab() === "final") {
            <app-final-panel [documentId]="d.id" [version]="d.version" [blocks]="blocks()" />
          } @else {
            <div class="editor-bar">
              <span>Headings <code>#</code>, list items <code>-</code> and tables <code>|</code> keep their structure. Unchanged blocks keep their identifiers and sources.</span>
              <div class="row-actions">
                <button class="secondary-button" (click)="discard()" [disabled]="!dirty()">Discard</button>
                <button class="secondary-button" (click)="restoreDialog.showModal()"><svg [lucideIcon]="i.Undo2" [size]="15" /> Restore original</button>
              </div>
            </div>
            <label class="sr-only" for="studio-editor">Editable document content</label>
            <textarea id="studio-editor" class="text-editor studio-editor" [ngModel]="draft()" (ngModelChange)="draft.set($event)" spellcheck="true"></textarea>
            <div class="text-meta"><span>{{ draftWords() }} words · {{ draft().length.toLocaleString() }} characters</span>@if (dirty()) { <span class="unsaved"><i></i>Unsaved</span> }</div>
          }
        </section>

        <!-- RIGHT: extraction overview -->
        <aside class="studio-panel overview" aria-label="Document extraction overview">
          <h2 class="panel-title">Extraction overview</h2>
          <dl class="facts">
            <div><dt>Format</dt><dd>{{ kindText(d.kind) }} · {{ bytes(d.size) }}</dd></div>
            <div><dt>Method</dt><dd>{{ methodText(d.extractionMethod) }}</dd></div>
            <div><dt>Language</dt><dd [title]="d.language?.method ?? 'Only French and English are detected, and only with a clear margin.'">{{ languageText(d.language?.code) }}</dd></div>
            <div><dt>Words</dt><dd>{{ d.stats?.words?.toLocaleString() ?? "—" }}</dd></div>
            <div><dt>Characters</dt><dd>{{ d.stats?.characters?.toLocaleString() ?? "—" }}</dd></div>
            <div><dt>Paragraphs</dt><dd>{{ d.stats?.paragraphs ?? "—" }}</dd></div>
            <div><dt>Headings</dt><dd>{{ d.stats?.headings ?? "—" }}</dd></div>
            <div><dt>Lists · tables</dt><dd>{{ d.stats?.listItems ?? 0 }} · {{ d.stats?.tables ?? 0 }}</dd></div>
            <div><dt>Pages</dt><dd>{{ d.pageCount ?? "Not applicable" }}</dd></div>
            @if (d.quality?.ocrMeanConfidence !== undefined) {
              <div><dt>OCR confidence</dt><dd>{{ d.quality!.ocrMeanConfidence }}% <small>(Tesseract mean)</small></dd></div>
            }
            <div><dt>Reading time</dt><dd>{{ d.stats?.readingMinutes ?? 0 }} min</dd></div>
          </dl>

          @if (d.quality; as q) {
            <h2 class="panel-title">Extraction quality</h2>
            <ul class="quality">
              <li [class.ok]="q.readable" [class.bad]="!q.readable"><svg [lucideIcon]="q.readable ? i.Check : i.Alert" [size]="14" /> {{ q.readable ? "Readable content extracted" : "No readable content" }}</li>
              @if (q.ocrPages.length) { <li><svg [lucideIcon]="i.Info" [size]="14" /> OCR used on page{{ q.ocrPages.length > 1 ? "s" : "" }} {{ q.ocrPages.join(", ") }}</li> }
              @if (q.emptyPages.length) { <li class="warn"><svg [lucideIcon]="i.Alert" [size]="14" /> Empty page{{ q.emptyPages.length > 1 ? "s" : "" }}: {{ q.emptyPages.join(", ") }}</li> }
              @for (l of q.lowConfidenceBlocks.slice(0, 8); track l.blockId) {
                <li class="warn"><button (click)="goTo(l.blockId)"><svg [lucideIcon]="i.Alert" [size]="14" /> Low OCR confidence ({{ l.confidence }}%){{ l.page ? " · page " + l.page : "" }}</button></li>
              }
              @for (t of q.tablesToReview; track t) { <li class="warn"><button (click)="goTo(t)"><svg [lucideIcon]="i.Alert" [size]="14" /> Table may need manual review</button></li> }
              @for (u of q.unsupportedContent; track $index) { <li class="warn"><svg [lucideIcon]="i.Alert" [size]="14" /> {{ u }}</li> }
              @for (f of q.formattingLoss; track $index) { <li><svg [lucideIcon]="i.Info" [size]="14" /> {{ f }}</li> }
            </ul>
            <p class="disclaimer"><svg [lucideIcon]="i.Shield" [size]="14" /> {{ q.disclaimer }}</p>
          }

          @if (d.warnings?.length) {
            <h2 class="panel-title">Warnings <small>{{ d.warnings!.length }}</small></h2>
            <ul class="quality">@for (w of d.warnings; track $index) { <li class="warn"><svg [lucideIcon]="i.Alert" [size]="14" /> {{ w.message }}</li> }</ul>
          }

          <h2 class="panel-title">Processing</h2>
          <dl class="facts compact">
            <div><dt>Imported</dt><dd>{{ d.createdAt | date: "MMM d, y · HH:mm:ss" }}</dd></div>
            @if (d.processing?.startedAt) { <div><dt>Started</dt><dd>{{ d.processing!.startedAt | date: "HH:mm:ss" }}</dd></div> }
            @if (d.processing?.completedAt) { <div><dt>Completed</dt><dd>{{ d.processing!.completedAt | date: "HH:mm:ss" }}</dd></div> }
            @if (d.processing?.durationMs !== undefined) { <div><dt>Duration</dt><dd>{{ (d.processing!.durationMs! / 1000) | number: "1.1-1" }} s</dd></div> }
            <div><dt>Attempts</dt><dd>{{ d.attempts }}</dd></div>
            <div><dt>SHA-256</dt><dd><code [title]="d.checksum">{{ d.checksum.slice(0, 16) }}…</code></dd></div>
          </dl>
          @if (metadataEntries().length) {
            <h2 class="panel-title">File metadata</h2>
            <dl class="facts compact">@for (m of metadataEntries(); track m[0]) { <div><dt>{{ m[0] }}</dt><dd>{{ m[1] }}</dd></div> }</dl>
          }

          <div class="upcoming-card">
            <span class="badge online"><svg [lucideIcon]="i.Sparkles" [size]="12" /> Multi-agent analysis</span>
            <b>AI document analysis</b>
            <p>Eight agents review facts, writing, contradictions and missing information; every finding cites these blocks. Nothing is sent to an AI provider until you confirm.</p>
            @if (d.status === "completed") { <button class="secondary-button small" (click)="tab.set('analysis'); panel.set('content')"><svg [lucideIcon]="i.Sparkles" [size]="14" /> Open AI analysis</button> }
          </div>
          @if (d.status === "completed") { <app-twin-overview [documentId]="d.id" (analyze)="tab.set('analysis'); panel.set('content')" /> }
        </aside>
      </div>
    }

    <dialog #restoreDialog class="modal" aria-labelledby="restore-title">
      <h2 id="restore-title">Restore the original extraction?</h2>
      <p>The current edited version will be replaced by the immutable original extraction. Your edits will be lost; the original is never modified.</p>
      <div class="modal-actions">
        <button class="secondary-button" (click)="restoreDialog.close()">Keep my edits</button>
        <button class="danger-button" (click)="restore()" [disabled]="saving()"><svg [lucideIcon]="i.Undo2" [size]="16" /> Restore original</button>
      </div>
    </dialog>
  `,
})
export class StudioComponent implements OnDestroy {
  readonly docs = inject(DocumentsService);
  /** Route parameter (withComponentInputBinding). */
  id = input<string>();
  /** Optional ?block= deep link (from the Verification Center). */
  block = input<string>();
  i = { ArrowLeft: LucideArrowLeft, Save: LucideSave, Undo2: LucideUndo2, ListTree: LucideListTree, FileText: LucideFileText, Eye: LucideEye, PenLine: LucidePenLine, Alert: LucideTriangleAlert, Sparkles: LucideSparkles, Info: LucideInfo, Download: LucideDownload, Layers: LucideLayers, Shield: LucideShieldCheck, Check: LucideCheck, FilePlus: LucideFilePlus, ArrowUpRight: LucideArrowUpRight, Bot: LucideBot };
  bytes = bytes;
  kindText = kindText;
  methodText = methodText;
  languageText = languageText;
  statusText = statusText;
  statusTone = statusTone;

  doc = signal<DocRecord | null>(null);
  content = signal<DocumentDetail["content"]>(null);
  blocks = signal<DocumentBlock[]>([]);
  originalBlocks = signal<DocumentBlock[] | null>(null);
  version = signal<"current" | "original">("current");
  tab = signal<CenterTab>("extracted");
  panel = signal<"structure" | "content" | "overview">("content");
  activeId = signal<string | null>(null);
  draft = signal("");
  saved = signal("");
  saving = signal(false);
  notice = signal("");
  loadError = signal("");
  navLimit = signal(300);
  originalRaw = signal<string | null>(null);
  originalText = signal<string | null>(null);
  originalLoading = signal(false);
  originalError = signal("");
  imageSize = signal<{ w: number; h: number } | null>(null);
  recent = signal<DocRecord[]>([]);
  pickerLoading = signal(true);
  pickerError = signal("");
  restoreDialog = viewChild.required<ElementRef<HTMLDialogElement>>("restoreDialog");

  dirty = computed(() => this.draft() !== this.saved());
  draftWords = computed(() => this.draft().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0);
  shownBlocks = computed(() => (this.version() === "original" ? (this.originalBlocks() ?? []) : this.blocks()));
  headings = computed(() => this.shownBlocks().filter((b) => b.type === "heading"));
  pageNumbers = computed(() => [...new Set(this.shownBlocks().map((b) => b.page).filter((p): p is number => !!p))]);
  visibleNav = computed(() => this.shownBlocks().slice(0, this.navLimit()));
  preview = computed(() => this.content()?.previewHtml ?? null);
  imageSrc = computed(() => this.originalRaw() ?? "");
  metadataEntries = computed(() =>
    Object.entries(this.doc()?.metadata ?? {})
      .filter(([, v]) => v !== "" && v !== undefined)
      .slice(0, 12)
      .map(([k, v]) => [k.replace(/([A-Z])/g, " $1").toLowerCase(), String(v)] as const),
  );
  readonly PDF_PREVIEW_PAGES = 50;
  pdfPages = computed(() => {
    const d = this.doc();
    if (d?.kind !== "pdf") return [];
    const blocks = this.shownBlocks();
    return (d.pages ?? []).slice(0, this.PDF_PREVIEW_PAGES).map((p) => {
      const w = p.width ?? 0;
      const h = p.height ?? 0;
      const regions = w && h
        ? blocks
            .filter((b) => b.page === p.number && b.source.region)
            .map((b) => {
              const r = b.source.region!;
              return { id: b.id, label: b.source.label, box: { left: (r.x0 / w) * 100, top: (r.y0 / h) * 100, width: ((r.x1 - r.x0) / w) * 100, height: ((r.y1 - r.y0) / h) * 100 } };
            })
        : [];
      return { number: p.number, method: p.method, ratio: w && h ? `${w} / ${h}` : "210 / 297", regions };
    });
  });
  pdfPagesHidden = computed(() => (this.doc()?.pageCount ?? 0) > this.PDF_PREVIEW_PAGES);
  pageImageUrl(page: number) {
    return apiUrl(`/api/documents/${encodeURIComponent(this.doc()!.id)}/pages/${page}/image`);
  }
  ocrRegions = computed(() => {
    const meta = this.doc()?.metadata;
    const w = Number(meta?.["width"]);
    const h = Number(meta?.["height"]);
    if (!w || !h) return [];
    return this.shownBlocks()
      .filter((b) => b.source.region)
      .map((b) => {
        const r = b.source.region!;
        return { id: b.id, label: b.source.label, box: { left: (r.x0 / w) * 100, top: (r.y0 / h) * 100, width: ((r.x1 - r.x0) / w) * 100, height: ((r.y1 - r.y0) / h) * 100 } };
      });
  });

  private objectUrl?: string;
  private unload = (e: BeforeUnloadEvent) => {
    if (this.dirty()) e.preventDefault();
  };

  constructor() {
    window.addEventListener("beforeunload", this.unload);
    effect(() => {
      const id = this.id();
      this.resetState();
      if (id) void this.load(id);
      else void this.loadPicker();
    });
    // Reload when processing of this document finishes elsewhere.
    effect(() => {
      const id = this.id();
      const live = id ? this.docs.live()[id] : undefined;
      const d = this.doc();
      if (live && d && isActive(d.status) && !isActive(live.status)) void this.load(id!);
    });
  }
  ngOnDestroy() {
    window.removeEventListener("beforeunload", this.unload);
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }
  /** Used by the route guard. */
  canLeave() {
    return !this.dirty() || confirm("You have unsaved changes. Leave without saving?");
  }

  private resetState() {
    this.doc.set(null);
    this.content.set(null);
    this.blocks.set([]);
    this.originalBlocks.set(null);
    this.loadError.set("");
    this.tab.set("extracted");
    this.version.set("current");
    this.originalRaw.set(null);
    this.originalText.set(null);
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = undefined;
  }
  private async loadPicker() {
    this.pickerLoading.set(true);
    try {
      this.recent.set((await this.docs.list({ status: "completed", sort: "updatedAt", order: "desc", limit: 20 })).items);
      this.pickerError.set("");
    } catch (e) {
      this.pickerError.set(DocumentsService.message(e));
    } finally {
      this.pickerLoading.set(false);
    }
  }
  private async load(id: string) {
    try {
      const detail = await this.docs.get(id);
      this.doc.set(detail.document);
      this.content.set(detail.content);
      const text = detail.content?.currentText ?? "";
      this.draft.set(text);
      this.saved.set(text);
      if (detail.document.status === "completed") this.blocks.set(await this.docs.blocks(id, "current"));
      const target = this.block();
      if (target && this.blocks().some((b) => b.id === target)) this.goTo(target);
    } catch (e) {
      this.loadError.set(DocumentsService.message(e, "Document not found."));
    }
  }

  typeShort(type: string) {
    return ({ heading: "H", paragraph: "¶", list_item: "•", table: "▦", caption: "C", unknown: "?" } as Record<string, string>)[type] ?? "?";
  }
  async setVersion(v: "current" | "original") {
    this.version.set(v);
    if (v === "original" && !this.originalBlocks() && this.id()) this.originalBlocks.set(await this.docs.blocks(this.id()!, "original"));
  }
  /** Navigate to a block: switch to the structured view, scroll, highlight. */
  goTo(blockId: string) {
    this.activeId.set(blockId);
    this.panel.set("content");
    if (["edit", "analysis", "review", "assistant", "final"].includes(this.tab())) this.tab.set("extracted");
    if (this.version() !== "current") this.version.set("current");
    if (this.tab() === "original" && this.doc()?.kind !== "image") this.tab.set("extracted");
    if (this.tab() === "original") return;
    setTimeout(() => {
      const el = document.getElementById(`blk-${blockId}`);
      el?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    });
  }
  goToPage(page: number) {
    const first = this.shownBlocks().find((b) => b.page === page);
    if (first) this.goTo(first.id);
  }

  async openOriginal() {
    this.tab.set("original");
    const d = this.doc();
    if (!d || this.originalRaw() || this.originalText() !== null || d.kind === "docx" || d.kind === "pdf") return;
    this.originalLoading.set(true);
    this.originalError.set("");
    try {
      const blob = await this.docs.originalBlob(d.id);
      if (d.kind === "image") {
        this.objectUrl = URL.createObjectURL(blob);
        this.originalRaw.set(this.objectUrl);
      } else this.originalText.set(await blob.text());
    } catch (e) {
      this.originalError.set(DocumentsService.message(e, "The original file could not be loaded."));
    } finally {
      this.originalLoading.set(false);
    }
  }

  /** Reloads the document after an approved change (review panel). */
  async refresh() {
    const id = this.id();
    if (id) await this.load(id);
  }
  flash(message: string) {
    this.notice.set(message);
    setTimeout(() => this.notice.set(""), 4000);
  }
  async save() {
    const d = this.doc();
    if (!d || !this.dirty()) return;
    this.saving.set(true);
    try {
      const r = await this.docs.saveContent(d.id, d.version, this.draft());
      this.doc.set({ ...d, ...r.document });
      this.saved.set(r.content.currentText);
      this.draft.set(r.content.currentText);
      this.blocks.set(await this.docs.blocks(d.id, "current"));
      const s = r.summary;
      this.flash(`Saved version ${r.document.version} · ${s["unchanged"]} unchanged, ${s["edited"]} edited, ${s["added"]} new block(s).`);
    } catch (e) {
      this.flash(DocumentsService.message(e, "The changes could not be saved."));
    } finally {
      this.saving.set(false);
    }
  }
  discard() {
    this.draft.set(this.saved());
  }
  async restore() {
    const d = this.doc();
    if (!d) return;
    this.saving.set(true);
    try {
      const r = await this.docs.restoreOriginal(d.id, d.version);
      this.doc.set({ ...d, ...r.document });
      this.saved.set(r.content.currentText);
      this.draft.set(r.content.currentText);
      this.blocks.set(await this.docs.blocks(d.id, "current"));
      this.restoreDialog().nativeElement.close();
      this.flash("The original extraction was restored.");
    } catch (e) {
      this.flash(DocumentsService.message(e));
    } finally {
      this.saving.set(false);
    }
  }
}
