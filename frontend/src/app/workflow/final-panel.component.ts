import { Component, effect, inject, input, signal, untracked } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { LucideDynamicIcon, LucideDownload, LucideShieldCheck, LucideFileJson, LucideFileText, LucideHistory } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import type { DocumentBlock } from "../documents/documents.models";
import { CATEGORY_NAMES } from "../analysis/analysis.service";
import { PASSPORT_STATUS, WorkflowService, type Passport, type StructuredSummary } from "./workflow.service";

/** Final approved document, Document Health Passport, version history and local exports (no AI). */
@Component({
  selector: "app-final-panel",
  imports: [DatePipe, FormsModule, LucideDynamicIcon],
  template: `
    <div class="final-layout">
      <section class="final-doc" aria-label="Final document preview">
        <header class="final-bar">
          <div><h2 class="panel-title">Final document <small>version {{ version() }}</small></h2><p class="muted small">The current approved text, as it will be exported.</p></div>
          <div class="export-actions">
            <label><input type="checkbox" [(ngModel)]="withSummary" /> Summary</label>
            <label><input type="checkbox" [(ngModel)]="withPassport" /> Passport</label>
            <a class="primary-button small" [href]="api.exportUrl(documentId(), 'pdf', { summary: withSummary, passport: withPassport })" download><svg [lucideIcon]="i.Pdf" [size]="14" /> PDF</a>
            <a class="secondary-button small" [href]="api.exportUrl(documentId(), 'json', { summary: withSummary })" download><svg [lucideIcon]="i.Json" [size]="14" /> JSON</a>
          </div>
        </header>
        <article class="final-page">
          @for (b of blocks(); track b.id) {
            @switch (b.type) {
              @case ("heading") { <div class="f-h" [attr.data-level]="b.level ?? 1" role="heading" [attr.aria-level]="(b.level ?? 1) + 1">{{ b.text }}</div> }
              @case ("list_item") { <p class="f-li">{{ b.ordered ? (b.marker ?? "•") : "•" }} {{ b.text }}</p> }
              @case ("table") { <div class="table-wrap"><table>@for (row of b.table?.rows ?? []; track $index; let r = $index) { <tr>@for (c of row; track $index) { @if (r === 0) { <th>{{ c }}</th> } @else { <td>{{ c }}</td> } }</tr> }</table></div> }
              @default { <p [class.f-new]="b.status === 'new'">{{ b.text }}</p> }
            }
          }
        </article>
        @if (summary(); as s) {
          <div class="summary-card">
            <b>Structured summary <small class="muted">(assistant, version {{ s.version }})</small></b>
            <p>{{ s.data.purpose }}</p>
            @if (s.data.keyPoints.length) { <ul>@for (k of s.data.keyPoints; track $index) { <li>{{ k }}</li> }</ul> }
          </div>
        }
      </section>

      <aside class="passport" aria-label="Document Health Passport">
        <h2 class="panel-title"><svg [lucideIcon]="i.Shield" [size]="16" /> Document Health Passport</h2>
        @if (error()) { <p class="form-error">{{ error() }}</p> }
        @if (passport(); as p) {
          <span [class]="'state ' + statusOf(p.status).tone">{{ statusOf(p.status).text }}</span>
          <dl class="facts compact">
            <div><dt>Document</dt><dd>{{ p.document.title }} · v{{ p.document.version }}</dd></div>
            <div><dt>Analysis</dt><dd>@if (p.analysis) { {{ p.analysis.date | date: "MMM d, y HH:mm" }} · {{ p.analysis.mode }} · v{{ p.analysis.documentVersion }}{{ p.analysis.outdated ? " (outdated)" : "" }} } @else { Not analyzed }</dd></div>
            <div><dt>Issues</dt><dd>{{ p.issues.detected }} detected · {{ p.issues.resolved }} resolved · {{ p.issues.rejected }} dismissed · {{ p.issues.open }} open</dd></div>
            <div><dt>Changes</dt><dd>{{ p.modifications.applied }} applied · {{ p.modifications.rejected }} rejected · {{ p.modifications.pending }} pending</dd></div>
            <div><dt>Verification</dt><dd>{{ p.verification.findings["confirmed"] ?? 0 }} confirmed · {{ p.verification.findings["uncertain"] ?? 0 }} uncertain · {{ p.verification.findings["unverified"] ?? 0 }} not cross-checked</dd></div>
            @if (p.verification.twin; as t) { <div><dt>Digital Twin</dt><dd>v{{ t.version }} · integrity {{ t.integrityValid ? "valid" : "not valid" }}{{ t.documentVersion !== p.document.version ? " · outdated" : "" }}</dd></div> }
          </dl>
          @if (categories(p).length) { <p class="small muted">{{ categories(p).join(" · ") }}</p> }
          <h3>Remaining contradictions</h3>
          <ul class="plain">@for (c of p.remaining.contradictions; track $index) { <li>{{ c.title }} <small>({{ c.severity }})</small></li> } @empty { <li class="muted">None open</li> }</ul>
          <h3>Missing information</h3>
          <ul class="plain">@for (m of p.remaining.missingInformation; track $index) { <li>{{ m.question || m.title }}</li> } @empty { <li class="muted">None open</li> }</ul>
          <h3><svg [lucideIcon]="i.History" [size]="13" /> Modification history</h3>
          <ul class="plain">@for (h of p.modifications.history; track h.version) { <li><b>v{{ h.version }}</b> · {{ h.source }}{{ h.note ? " · " + h.note : "" }} <small class="muted">{{ h.createdAt | date: "MMM d, HH:mm" }}</small></li> }</ul>
          <h3>Coverage and limitations</h3>
          <ul class="plain small">@for (l of p.limitations; track $index) { <li>{{ l }}</li> }</ul>
          <p class="disclaimer"><svg [lucideIcon]="i.Shield" [size]="13" /> {{ p.disclaimer }}</p>
        } @else if (!error()) {
          <div class="progress indeterminate"><i></i></div>
        }
      </aside>
    </div>
  `,
})
export class FinalPanelComponent {
  readonly api = inject(WorkflowService);
  documentId = input.required<string>();
  version = input.required<number>();
  blocks = input<DocumentBlock[]>([]);
  i = { Download: LucideDownload, Shield: LucideShieldCheck, Json: LucideFileJson, Pdf: LucideFileText, History: LucideHistory };
  passport = signal<Passport | null>(null);
  summary = signal<{ version: number; data: StructuredSummary } | null>(null);
  error = signal("");
  withSummary = true;
  withPassport = true;
  statusOf = (s: string) => PASSPORT_STATUS[s] ?? { text: s, tone: "muted" };
  categories = (p: Passport) => Object.entries(p.issues.byCategory).map(([k, v]) => `${CATEGORY_NAMES[k] ?? k} ${v}`);

  constructor() {
    effect(() => {
      const id = this.documentId();
      this.version();
      untracked(() => void this.load(id));
    });
  }
  private async load(id: string) {
    try {
      const [p, s] = await Promise.all([this.api.passport(id), this.api.summaries(id)]);
      this.passport.set(p);
      this.summary.set(s.items[0] ?? null);
      this.error.set("");
    } catch (e) {
      this.error.set(DocumentsService.message(e, "The passport could not be loaded."));
    }
  }
}
