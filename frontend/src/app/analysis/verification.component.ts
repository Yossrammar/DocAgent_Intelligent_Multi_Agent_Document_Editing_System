import { Component, OnDestroy, computed, effect, inject, input, signal, untracked } from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { LucideDynamicIcon, LucideShieldCheck } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { FindingCardComponent } from "./finding-card.component";
import { GROUPS } from "./analysis-panel.component";
import { AnalysisService, CATEGORY_NAMES, SEVERITY_RANK, type Finding, type Run, type Severity } from "./analysis.service";

const TABS = [
  ...GROUPS.filter((g) => g.id !== "security"),
  { id: "disagreements", label: "Agent disagreements", categories: [] as string[] },
  { id: "security", label: "Security", categories: ["security"] },
];
const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "info"];

@Component({
  selector: "app-verification",
  imports: [LucideDynamicIcon, FormsModule, RouterLink, DatePipe, FindingCardComponent],
  template: `
    <section class="page-heading">
      <div>
        <div class="eyebrow">VERIFICATION CENTER</div>
        <h1>Verification Center<span class="title-dot">.</span></h1>
        <p>Every finding links to the exact source block. Disagreements between agents are kept, never hidden.</p>
      </div>
    </section>
    <section class="analysis-page">
      @if (error()) { <div class="state-card error"><svg [lucideIcon]="i.Shield" [size]="20" /><div><b>Findings unavailable</b><p>{{ error() }}</p></div></div> }
      @if (runs().length) {
        <div class="lib-toolbar">
          <label class="lib-select"><span class="sr-only">Analysis</span>
            <select [ngModel]="selected()" (ngModelChange)="select($event)" aria-label="Analysis">
              @for (r of runs(); track r.id) { <option [value]="r.id">{{ r.documentTitle || "Document" }} · v{{ r.documentVersion }} · {{ r.mode }} · {{ r.createdAt | date: "MMM d, HH:mm" }}{{ r.outdated ? " · outdated" : "" }}</option> }
            </select>
          </label>
          <label class="lib-select"><span class="sr-only">Category</span>
            <select [ngModel]="category()" (ngModelChange)="category.set($event)" aria-label="Category">
              <option value="">All categories</option>
              @for (c of categories(); track c) { <option [value]="c">{{ catName(c) }}</option> }
            </select>
          </label>
          <div class="sev-filter" role="group" aria-label="Severity">
            @for (s of severities; track s) {
              <button [class.active]="severity().includes(s)" [attr.data-severity]="s" [attr.aria-pressed]="severity().includes(s)" (click)="toggleSeverity(s)">{{ s }} <small>{{ count(s) }}</small></button>
            }
          </div>
        </div>
        @if (run(); as r) {
          @if (r.outdated) { <p class="state-card"><b>Outdated</b>&nbsp;The document was edited after this analysis (version {{ r.documentVersion }}). <a [routerLink]="['/studio', r.documentId]">Run a new analysis</a>.</p> }
        }
        <div class="group-tabs wide" role="tablist">
          @for (t of tabs; track t.id) {
            <button role="tab" [class.active]="tab() === t.id" [attr.aria-selected]="tab() === t.id" (click)="tab.set(t.id)">{{ t.label }} <small>{{ tabCount(t.id) }}</small></button>
          }
        </div>
        <div class="finding-list grid">
          @for (f of shown(); track f.id) { <app-finding-card [finding]="f" [studioLink]="true" /> } @empty {
            <p class="muted">No findings match these filters.</p>
          }
        </div>
      } @else if (!loading()) {
        <div class="empty-state"><div class="empty-orb"><svg [lucideIcon]="i.Shield" [size]="30" /></div><h2>Nothing to verify yet</h2><p>Run an AI analysis from the Document Studio; contradictions, numerical checks, writing suggestions, missing information and external checks will appear here.</p><a class="primary-button" routerLink="/documents">Choose a document</a></div>
      }
    </section>
  `,
})
export class VerificationComponent implements OnDestroy {
  /** Optional ?run= query parameter. */
  run_ = input<string>(undefined, { alias: "run" });
  private svc = inject(AnalysisService);
  i = { Shield: LucideShieldCheck };
  tabs = TABS;
  severities = SEVERITIES;
  runs = signal<Run[]>([]);
  selected = signal("");
  findings = signal<Finding[]>([]);
  tab = signal("all");
  category = signal("");
  severity = signal<Severity[]>([]);
  error = signal("");
  loading = signal(true);
  run = computed(() => this.runs().find((r) => r.id === this.selected()));
  categories = computed(() => [...new Set(this.findings().map((f) => f.category))]);
  private base = computed(() => this.findings().filter((f) => (!this.category() || f.category === this.category()) && (!this.severity().length || this.severity().includes(f.severity))));
  shown = computed(() => this.base().filter((f) => this.inTab(f, this.tab())));
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    void this.load();
    effect(() => {
      this.svc.changes();
      untracked(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.load(true), 500);
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.timer);
  }
  catName = (c: string) => CATEGORY_NAMES[c] ?? c;
  count = (s: Severity) => this.findings().filter((f) => f.severity === s).length;
  tabCount = (t: string) => this.base().filter((f) => this.inTab(f, t)).length;
  private inTab(f: Finding, t: string) {
    if (t === "disagreements") return !!f.disagreement;
    const g = TABS.find((x) => x.id === t)!;
    return !g.categories.length || g.categories.includes(f.category);
  }
  toggleSeverity(s: Severity) {
    this.severity.update((all) => (all.includes(s) ? all.filter((x) => x !== s) : [...all, s]));
  }
  async select(id: string) {
    this.selected.set(id);
    try {
      const { items } = await this.svc.findings(id);
      items.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
      this.findings.set(items);
    } catch (e) {
      this.error.set(DocumentsService.message(e, "Findings could not be loaded."));
    }
  }
  private async load(quiet = false) {
    try {
      const { items } = await this.svc.list(undefined, 30);
      const done = items.filter((r) => ["completed", "partial", "cancelled"].includes(r.status));
      this.runs.set(done);
      const wanted = this.selected() || this.run_() || done.find((r) => !r.outdated)?.id || done[0]?.id;
      if (wanted) await this.select(wanted);
      this.error.set("");
    } catch (e) {
      if (!quiet) this.error.set(DocumentsService.message(e, "Analyses could not be loaded."));
    } finally {
      this.loading.set(false);
    }
  }
}
