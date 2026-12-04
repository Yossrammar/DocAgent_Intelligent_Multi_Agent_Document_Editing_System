import { Component, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
import { DatePipe } from "@angular/common";
import { RouterLink } from "@angular/router";
import { LucideDynamicIcon, LucideOrbit, LucideRefreshCw, LucideTriangleAlert } from "@lucide/angular";
import { HttpErrorResponse } from "@angular/common/http";
import { DocumentsService } from "../documents/documents.service";
import { TwinService, type Freshness, type Twin, type TwinProgress } from "./twin.service";

/** Compact Digital Twin status for the Document Studio side panel. */
@Component({
  selector: "app-twin-overview",
  imports: [LucideDynamicIcon, RouterLink, DatePipe],
  template: `
    <div class="twin-mini" [class.stale]="freshness()?.stale">
      <div class="twin-mini-head">
        <span class="badge online"><svg [lucideIcon]="i.Orbit" [size]="12" /> Digital Twin</span>
        @if (twin(); as t) { <small>v{{ t.version }} · doc v{{ t.documentVersion }}</small> }
      </div>
      @if (generating()) {
        <p class="muted small" aria-live="polite">{{ progress()?.message ?? "Generating…" }}</p>
      } @else if (twin(); as t) {
        @if (freshness()?.stale) {
          <p class="twin-warn"><svg [lucideIcon]="i.Warn" [size]="14" /> {{ freshness()!.reasons[0] }}</p>
        }
        <dl class="twin-mini-stats">
          <div><dt>Facts</dt><dd>{{ t.statistics?.facts ?? 0 }}</dd></div>
          <div><dt>Entities</dt><dd>{{ t.statistics?.entities ?? 0 }}</dd></div>
          <div><dt>Relations</dt><dd>{{ t.statistics?.relationships ?? 0 }}</dd></div>
          <div><dt>Contradictions</dt><dd [class.bad]="(t.statistics?.contradictions ?? 0) > 0">{{ t.statistics?.contradictions ?? 0 }}</dd></div>
          <div><dt>Calculations</dt><dd>{{ t.statistics?.calculations ?? 0 }}</dd></div>
          <div><dt>Integrity</dt><dd [class.ok]="t.integrity?.valid" [class.bad]="!t.integrity?.valid">{{ t.integrity?.valid ? "Valid" : "Issues" }}</dd></div>
        </dl>
        <p class="muted small">Generated {{ t.generatedAt | date: "MMM d, HH:mm" }} from a {{ t.analysis?.mode }} analysis{{ t.coverage?.complete ? "" : " · coverage limited" }}.</p>
        <div class="twin-mini-actions">
          <a class="secondary-button small" [routerLink]="['/digital-twin']" [queryParams]="{ doc: documentId() }"><svg [lucideIcon]="i.Orbit" [size]="14" /> Open Digital Twin</a>
          @if (freshness()?.stale || freshness()?.newerAnalysisId) {
            @if (canRegenerate()) {
              <button class="secondary-button small" (click)="generate()"><svg [lucideIcon]="i.Refresh" [size]="14" /> Regenerate</button>
            } @else {
              <button class="secondary-button small" (click)="analyze.emit()">Analyze current version</button>
            }
          }
        </div>
      } @else if (needsAnalysis()) {
        <p class="muted small">{{ error() }}</p>
        <button class="secondary-button small" (click)="analyze.emit()">Open AI analysis</button>
      } @else if (!loading()) {
        <p class="muted small">Turn the validated analysis into a traceable graph of facts, entities, relationships and calculations. Deterministic: no additional AI request.</p>
        <button class="secondary-button small" (click)="generate()"><svg [lucideIcon]="i.Orbit" [size]="14" /> Generate Digital Twin</button>
        @if (error()) { <p class="form-error small">{{ error() }}</p> }
      }
    </div>
  `,
})
export class TwinOverviewComponent {
  documentId = input.required<string>();
  analyze = output<void>();
  private svc = inject(TwinService);
  i = { Orbit: LucideOrbit, Refresh: LucideRefreshCw, Warn: LucideTriangleAlert };
  twin = signal<Twin | null>(null);
  freshness = signal<Freshness | null>(null);
  loading = signal(true);
  busy = signal(false);
  error = signal("");
  needsAnalysis = signal(false);
  progress = computed((): TwinProgress | undefined => this.svc.progress()[this.documentId()]);
  generating = computed(() => this.busy() || this.progress()?.status === "generating");
  /** Regeneration is possible when an analysis of the current version exists. */
  canRegenerate = computed(() => !!this.freshness()?.newerAnalysisId);

  constructor() {
    effect(() => {
      const id = this.documentId();
      this.svc.changes();
      untracked(() => void this.load(id));
    });
  }
  private async load(id: string) {
    try {
      const r = await this.svc.current(id);
      this.twin.set(r.twin);
      this.freshness.set(r.freshness);
      this.error.set("");
    } catch (e) {
      this.twin.set(null);
      this.error.set(DocumentsService.message(e, "Digital Twin status unavailable."));
    } finally {
      this.loading.set(false);
    }
  }
  async generate() {
    this.busy.set(true);
    this.error.set("");
    this.needsAnalysis.set(false);
    try {
      const r = await this.svc.generate(this.documentId(), { enrich: false });
      this.twin.set(r.twin);
      await this.load(this.documentId());
    } catch (e) {
      const code = e instanceof HttpErrorResponse ? e.error?.error?.code : "";
      this.needsAnalysis.set(["ANALYSIS_REQUIRED", "ANALYSIS_OUTDATED"].includes(code));
      this.error.set(DocumentsService.message(e, "The Digital Twin could not be generated."));
    } finally {
      this.busy.set(false);
    }
  }
}
