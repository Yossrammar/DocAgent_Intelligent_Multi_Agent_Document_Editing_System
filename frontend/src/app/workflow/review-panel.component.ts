import { Component, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
import { DatePipe, NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { HttpErrorResponse } from "@angular/common/http";
import { LucideDynamicIcon, LucideCheck, LucideX, LucideRefreshCw, LucideCircleHelp, LucideScale, LucidePenLine, LucideSparkles, LucideCalculator, LucideHistory } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { CATEGORY_NAMES } from "../analysis/analysis.service";
import type { DocumentBlock } from "../documents/documents.models";
import { WorkflowService, wordDiff, type NewProposal, type Proposal, type ReviewFinding, type ReviewOverview } from "./workflow.service";

const SOURCE_NAMES: Record<string, string> = { finding: "AI finding", assistant: "Assistant", simulation: "Domino simulation", manual: "Manual" };

/**
 * Human validation: every change is a reviewable proposal and nothing is applied without an explicit click.
 * Proposals target one block of one version; the server refuses stale or ambiguous targets.
 */
@Component({
  selector: "app-review-panel",
  imports: [DatePipe, FormsModule, NgTemplateOutlet, LucideDynamicIcon],
  template: `
    @if (loading() && !data()) { <div class="progress indeterminate"><i></i></div> }
    @if (error()) { <div class="state-card error" role="alert"><svg [lucideIcon]="i.X" [size]="18" /><div><b>Review unavailable</b><p>{{ error() }}</p></div></div> }
    @if (data(); as d) {
      <div class="review-head">
        <div>
          <h2 class="panel-title">Review & approve</h2>
          <p class="muted small">
            @if (d.run) { Findings from the analysis of version {{ d.run.documentVersion }} · document is at version {{ d.document.version }}. }
            @else { No analysis yet: run one in the AI analysis tab, or use the assistant. }
            Nothing changes until you approve it.
          </p>
        </div>
        <div class="review-stats">
          <span><b>{{ open().length }}</b> to review</span><span><b>{{ pending().length }}</b> proposals</span><span class="ok"><b>{{ decidedCount() }}</b> decided</span>
        </div>
      </div>
      @if (d.run?.outdated) {
        <div class="twin-banner warn" role="status">
          <svg [lucideIcon]="i.Refresh" [size]="18" />
          <div><b>The document changed since this analysis.</b> Findings may be outdated; each correction is re-checked against the current text before it is applied.</div>
          <button class="secondary-button small" (click)="reanalyze.emit()">Re-analyze</button>
        </div>
      }
      @if (notice()) { <div class="toast inline" role="status">{{ notice() }}</div> }

      @if (pending().length) {
        <section class="review-section">
          <header><h3>Pending proposals <small>{{ pending().length }}</small></h3>
            @if (pending().length > 1) { <button class="secondary-button small" (click)="applyMany(pending())" [disabled]="disabled()"><svg [lucideIcon]="i.Check" [size]="14" /> Approve all {{ pending().length }}</button> }
          </header>
          @for (p of pending(); track p.id) {
            <article class="proposal">
              <header><span class="badge">{{ sourceName(p.source) }}</span><button class="link" (click)="jump.emit(p.blockId)">{{ blockLabel(p.blockId) }}</button><small>v{{ p.baseVersion }}</small></header>
              @if (p.reason) { <p class="why">{{ p.reason }}</p> }
              <ng-container *ngTemplateOutlet="diffTpl; context: { $implicit: p }" />
              <div class="row-actions">
                <button class="primary-button small" (click)="applyMany([p])" [disabled]="disabled()"><svg [lucideIcon]="i.Check" [size]="14" /> Approve & apply</button>
                <button class="secondary-button small" (click)="rejectProposal(p)" [disabled]="disabled()"><svg [lucideIcon]="i.X" [size]="14" /> Reject</button>
              </div>
            </article>
          }
        </section>
      }

      <section class="review-section">
        <header><h3>Findings to review <small>{{ open().length }}</small></h3></header>
        @for (f of open(); track f.id) {
          <article class="finding" [attr.data-severity]="f.severity">
            <header><span class="sev" [attr.data-severity]="f.severity">{{ f.severity }}</span><span class="cat">{{ categoryName(f.category) }}</span></header>
            <h4>{{ f.title }}</h4>
            @if (f.explanation) { <p class="why">{{ f.explanation }}</p> }
            @switch (f.action) {
              @case ("correction") {
                <div class="diff-inline"><ng-container *ngTemplateOutlet="diffTpl; context: { $implicit: { original: f.original, proposed: f.proposed, kind: 'replace' } }" /></div>
                @if (f.evidence[0]; as e) { <button class="link small" (click)="jump.emit(e.blockId)">{{ e.label }}</button> }
                <div class="row-actions">
                  <button class="primary-button small" (click)="acceptCorrection(f)" [disabled]="disabled() || !f.evidence.length"><svg [lucideIcon]="i.Check" [size]="14" /> Accept & apply</button>
                  <button class="secondary-button small" (click)="decide(f, 'rejected')" [disabled]="disabled()"><svg [lucideIcon]="i.X" [size]="14" /> Reject</button>
                </div>
              }
              @case ("contradiction") {
                @if (f.calculation; as c) { <p class="calc-line"><svg [lucideIcon]="i.Calc" [size]="14" /> Stated {{ c.declared }} {{ c.unit }} · calculated {{ c.expected }} {{ c.unit }}</p> }
                <p class="muted small"><svg [lucideIcon]="i.Scale" [size]="13" /> Choose the correct value: edit the passage that is wrong (or both), then apply. Nothing is changed automatically.</p>
                @for (e of f.evidence; track $index; let k = $index) {
                  <label class="passage-edit">
                    <button type="button" class="link small" (click)="jump.emit(e.blockId)">{{ e.label }}</button>
                    <textarea rows="2" [ngModel]="edits()[f.id + ':' + k] ?? e.quote" (ngModelChange)="setEdit(f.id + ':' + k, $event)" [attr.aria-label]="'Correct text for ' + e.label"></textarea>
                    @if (f.calculation && f.calculation.declaredEvidence?.quote === e.quote && suggestion(e.quote, f.calculation.declared, f.calculation.expected); as s) {
                      <button type="button" class="chip" (click)="setEdit(f.id + ':' + k, s)">Use calculated value {{ f.calculation.expected }}</button>
                    }
                  </label>
                }
                <div class="row-actions">
                  <button class="primary-button small" (click)="resolveConflict(f)" [disabled]="disabled() || !changedPassages(f).length"><svg [lucideIcon]="i.Check" [size]="14" /> Apply correction</button>
                  <button class="secondary-button small" (click)="decide(f, 'resolved')" [disabled]="disabled()">Values are correct</button>
                  <button class="secondary-button small" (click)="decide(f, 'rejected')" [disabled]="disabled()">Not an issue</button>
                </div>
              }
              @case ("missing") {
                @if (f.question) { <p class="question"><svg [lucideIcon]="i.Help" [size]="14" /> {{ f.question }}</p> }
                <label class="passage-edit">
                  <span class="small muted">Your answer — added to the document exactly as written{{ f.evidence[0] ? " after " + f.evidence[0].label : " at the end" }}</span>
                  <textarea rows="2" [ngModel]="edits()[f.id] ?? ''" (ngModelChange)="setEdit(f.id, $event)" placeholder="Write the missing information…" [attr.aria-label]="'Answer: ' + (f.question || f.title)"></textarea>
                </label>
                <div class="row-actions">
                  <button class="primary-button small" (click)="answer(f)" [disabled]="disabled() || !(edits()[f.id] ?? '').trim()"><svg [lucideIcon]="i.Pen" [size]="14" /> Add to document</button>
                  <button class="secondary-button small" (click)="decide(f, 'rejected')" [disabled]="disabled()">Not applicable</button>
                </div>
              }
              @default {
                @if (f.evidence[0]; as e) { <p class="small"><button class="link" (click)="jump.emit(e.blockId)">{{ e.label }}</button> <q>{{ e.quote }}</q></p> }
                <p class="muted small">No automatic correction: edit the text in the Edit tab or ask the assistant for a proposal.</p>
                <div class="row-actions">
                  <button class="secondary-button small" (click)="decide(f, 'resolved')" [disabled]="disabled()"><svg [lucideIcon]="i.Check" [size]="14" /> Mark resolved</button>
                  <button class="secondary-button small" (click)="decide(f, 'rejected')" [disabled]="disabled()">Dismiss</button>
                </div>
              }
            }
          </article>
        } @empty {
          <p class="muted small">{{ d.run ? "Every finding has a decision." : "Findings appear here after an analysis." }}</p>
        }
      </section>

      @if (decided().length || closed().length) {
        <details class="review-section">
          <summary><svg [lucideIcon]="i.History" [size]="14" /> Decisions and history ({{ decided().length + closed().length }})</summary>
          <ul class="decision-list">
            @for (f of decided(); track f.id) { <li><span [class]="'state ' + tone(f.review!.decision)">{{ f.review!.decision }}</span> {{ f.title }} @if (f.review!.appliedVersion) { <small>→ v{{ f.review!.appliedVersion }}</small> }</li> }
            @for (p of closed(); track p.id) {
              <li><span [class]="'state ' + tone(p.status)">{{ p.status }}</span> {{ sourceName(p.source) }} · <q>{{ p.proposed.slice(0, 90) }}</q> @if (p.appliedVersion) { <small>→ v{{ p.appliedVersion }}</small> } @if (p.note) { <small class="muted">{{ p.note }}</small> } <small class="muted">{{ p.createdAt | date: "MMM d, HH:mm" }}</small></li>
            }
          </ul>
        </details>
      }
    }

    <ng-template #diffTpl let-p>
      @if (p.kind === "insert") {
        <div class="word-diff"><ins>{{ p.proposed }}</ins></div>
      } @else {
        <div class="word-diff" aria-label="Changes">
          @for (seg of diff(p.original, p.proposed); track $index) {
            @switch (seg.t) { @case ("del") { <del>{{ seg.s }}</del> } @case ("ins") { <ins>{{ seg.s }}</ins> } @default { <span>{{ seg.s }}</span> } }
          }
        </div>
      }
    </ng-template>
  `,
})
export class ReviewPanelComponent {
  private api = inject(WorkflowService);
  documentId = input.required<string>();
  version = input.required<number>();
  blocks = input<DocumentBlock[]>([]);
  /** True while the Studio has unsaved manual edits (approvals would conflict). */
  locked = input(false);
  /** Emitted after a new version was saved. */
  changed = output<number>();
  jump = output<string>();
  reanalyze = output<void>();
  i = { Check: LucideCheck, X: LucideX, Refresh: LucideRefreshCw, Help: LucideCircleHelp, Scale: LucideScale, Pen: LucidePenLine, Sparkles: LucideSparkles, Calc: LucideCalculator, History: LucideHistory };

  data = signal<ReviewOverview | null>(null);
  loading = signal(false);
  busy = signal(false);
  disabled = computed(() => this.busy() || this.locked());
  error = signal("");
  notice = signal("");
  edits = signal<Record<string, string>>({});
  open = computed(() => (this.data()?.findings ?? []).filter((f) => !f.review && f.status !== "dismissed"));
  decided = computed(() => (this.data()?.findings ?? []).filter((f) => f.review));
  decidedCount = computed(() => this.decided().length + this.closed().length);
  pending = computed(() => (this.data()?.proposals ?? []).filter((p) => p.status === "pending"));
  closed = computed(() => (this.data()?.proposals ?? []).filter((p) => p.status !== "pending"));
  diff = wordDiff;
  categoryName = (c: string) => CATEGORY_NAMES[c] ?? c;
  sourceName = (s: string) => SOURCE_NAMES[s] ?? s;
  tone = (s: string) => (["applied", "accepted", "answered", "resolved"].includes(s) ? "ok" : s === "stale" ? "warn" : "muted");
  blockLabel = (id: string) => this.blocks().find((b) => b.id === id)?.source.label ?? "Passage";

  constructor() {
    effect(() => {
      this.documentId();
      this.version();
      untracked(() => void this.load());
    });
  }
  async load() {
    this.loading.set(true);
    try {
      this.data.set(await this.api.review(this.documentId()));
      this.error.set("");
    } catch (e) {
      this.error.set(DocumentsService.message(e, "The review could not be loaded."));
    } finally {
      this.loading.set(false);
    }
  }
  setEdit(key: string, value: string) {
    this.edits.update((m) => ({ ...m, [key]: value }));
  }
  /** Rewrites the stated number in a quote with the calculated one (only when it occurs once). */
  suggestion(quote: string, declared: number, expected: number) {
    const tokens = [...quote.matchAll(/\d[\d\s.,]*\d|\d/g)].filter((m) => Number(m[0].replace(/[\s ]/g, "").replace(",", ".")) === declared);
    if (tokens.length !== 1) return null;
    const m = tokens[0];
    const value = Number.isInteger(expected) ? String(expected) : expected.toFixed(2).replace(".", ",");
    return quote.slice(0, m.index) + value + quote.slice(m.index! + m[0].length);
  }
  changedPassages(f: ReviewFinding) {
    return f.evidence.map((e, k) => ({ e, text: this.edits()[`${f.id}:${k}`] })).filter((x) => x.text !== undefined && x.text.trim() && x.text !== x.e.quote);
  }

  private async run(action: () => Promise<string>) {
    this.busy.set(true);
    this.notice.set("");
    try {
      this.notice.set(await action());
      this.error.set("");
    } catch (e) {
      const code = e instanceof HttpErrorResponse ? e.error?.error?.code : "";
      this.notice.set(DocumentsService.message(e, "The action failed."));
      if (code === "VERSION_CONFLICT") this.changed.emit(this.version());
    } finally {
      this.busy.set(false);
      await this.load();
    }
  }
  private async createAndApply(items: NewProposal[]) {
    const ids: string[] = [];
    for (const p of items) ids.push((await this.api.propose(this.documentId(), p)).proposal.id);
    const r = await this.api.apply(this.documentId(), ids, this.version());
    this.changed.emit(r.document.version);
    return `Applied — the document is now version ${r.document.version}. The analysis and Digital Twin are marked outdated until you re-run them.`;
  }
  applyMany(ps: Proposal[]) {
    return this.run(async () => {
      const r = await this.api.apply(this.documentId(), ps.map((p) => p.id), this.version());
      this.changed.emit(r.document.version);
      return `${r.applied} proposal(s) applied — version ${r.document.version}. Re-analyze to refresh findings and the Digital Twin.`;
    });
  }
  rejectProposal(p: Proposal) {
    return this.run(async () => (await this.api.reject(this.documentId(), p.id), "Proposal rejected; the document is unchanged."));
  }
  decide(f: ReviewFinding, decision: "rejected" | "resolved") {
    return this.run(async () => (await this.api.decide(this.documentId(), f.runId, f.fid, decision), decision === "rejected" ? "Finding dismissed." : "Finding marked as resolved (no text change)."));
  }
  acceptCorrection(f: ReviewFinding) {
    const e = f.evidence.find((x) => this.blocks().find((b) => b.id === x.blockId)?.text.includes(f.original!)) ?? f.evidence[0];
    return this.run(() => this.createAndApply([{ blockId: e.blockId, kind: "replace", original: f.original!, proposed: f.proposed!, source: "finding", runId: f.runId, fid: f.fid, reason: f.title }]));
  }
  resolveConflict(f: ReviewFinding) {
    const items = this.changedPassages(f).map(({ e, text }) => ({ blockId: e.blockId, kind: "replace" as const, original: e.quote, proposed: text!.trim(), source: "finding" as const, runId: f.runId, fid: f.fid, reason: `Resolved: ${f.title}` }));
    return this.run(() => this.createAndApply(items));
  }
  answer(f: ReviewFinding) {
    const blockId = f.evidence[0]?.blockId ?? this.blocks().at(-1)?.id;
    if (!blockId) return;
    return this.run(() => this.createAndApply([{ blockId, kind: "insert", proposed: this.edits()[f.id].trim(), source: "finding", runId: f.runId, fid: f.fid, reason: f.question || f.title }]));
  }
}
