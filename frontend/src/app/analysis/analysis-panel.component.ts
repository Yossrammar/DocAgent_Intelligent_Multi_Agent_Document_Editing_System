import { Component, OnDestroy, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { LucideDynamicIcon, LucideBot, LucidePlay, LucideRotateCw, LucideSquare, LucideTriangleAlert, LucideInfo, LucideShieldCheck } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { FindingCardComponent } from "./finding-card.component";
import { ACTIVE_RUN, AGENT_NAMES, AnalysisService, SEVERITY_RANK, type Evidence, type Finding, type Mode, type ProgressEvent, type RunDetail, type Task } from "./analysis.service";

export const GROUPS: { id: string; label: string; categories: string[] }[] = [
  { id: "all", label: "All", categories: [] },
  { id: "contradictions", label: "Contradictions", categories: ["contradiction", "date", "logic"] },
  { id: "numbers", label: "Numerical", categories: ["numerical", "unit"] },
  { id: "writing", label: "Writing", categories: ["grammar", "spelling", "readability", "reformulation"] },
  { id: "missing", label: "Missing info", categories: ["missing_information"] },
  { id: "external", label: "External", categories: ["external_verification"] },
  { id: "security", label: "Security", categories: ["security"] },
];
const TASKS: { id: Task; label: string }[] = [
  { id: "facts", label: "Facts & figures" },
  { id: "writing", label: "Writing review" },
  { id: "contradictions", label: "Contradictions" },
  { id: "missing", label: "Missing information" },
  { id: "verification", label: "Independent verification" },
  { id: "summary", label: "Summary & actions" },
];

@Component({
  selector: "app-analysis-panel",
  imports: [LucideDynamicIcon, FormsModule, RouterLink, DatePipe, DecimalPipe, FindingCardComponent],
  template: `
    <section class="analysis" aria-label="AI analysis">
      @let d = detail();
      @if (!configuring() && d) {
        @let r = d.run;
        <div class="run-head">
          <div>
            <span class="badge" [class.online]="r.status === 'completed'" [class.warning]="r.status === 'partial' || active()" [class.danger]="r.status === 'failed'">{{ r.status }}</span>
            <b>{{ modeName(r.mode) }} analysis</b> · version {{ r.documentVersion }} · {{ r.createdAt | date: "MMM d, HH:mm" }}
            @if (r.outdated) { <span class="badge warning">Outdated: the document was edited</span> }
          </div>
          <div class="row-actions">
            @if (active()) {
              <button class="secondary-button small" (click)="cancel()"><svg [lucideIcon]="i.Stop" [size]="14" /> Cancel</button>
            } @else {
              @if (r.status === "partial" || r.status === "failed" || r.status === "cancelled") {
                @if (!r.outdated) { <button class="secondary-button small" (click)="retry()"><svg [lucideIcon]="i.Retry" [size]="14" /> Retry</button> }
              }
              <button class="primary-button small" (click)="configuring.set(true)"><svg [lucideIcon]="i.Play" [size]="14" /> New analysis</button>
            }
          </div>
        </div>
        @if (r.message && r.status !== "completed") { <p class="muted small run-msg">{{ r.message }}</p> }

        <ol class="agent-track" aria-label="Agent progress">
          @for (a of d.agents; track a.agent) {
            @let live = liveAgent(a.agent);
            @let st = live?.agentStatus ?? a.status;
            <li [attr.data-status]="st" [title]="a.note || a.error?.message || ''">
              <i></i>
              <span>{{ agentName(a.agent) }}</span>
              <small>{{ st }}{{ a.model ? " · " + a.model : live?.model ? " · " + live?.model : "" }}</small>
            </li>
          }
        </ol>
        @if (active()) {
          @let p = liveRun()?.progress ?? r.progress;
          <div class="progress" [class.indeterminate]="!p?.total"><i [style.width.%]="p?.total ? (p!.done / p!.total) * 100 : 35"></i></div>
          <p class="muted small">{{ liveRun()?.message ?? r.message }}</p>
        }

        @if (r.quality; as q) {
          <div class="quality-grid">
            <div><b>{{ q.findings }}</b><span>findings</span></div>
            <div><b>{{ (q.bySeverity["critical"] ?? 0) + (q.bySeverity["high"] ?? 0) }}</b><span>high / critical</span></div>
            <div><b>{{ q.confirmed }}</b><span>independently confirmed</span></div>
            <div><b>{{ q.disputed }}</b><span>disputed</span></div>
            <div><b>{{ q.facts }}</b><span>facts extracted</span></div>
            <div><b>{{ q.deterministicChecks ? q.deterministicChecks.consistent + "/" + q.deterministicChecks.total : "—" }}</b><span>calculations consistent</span></div>
          </div>
          <p class="muted small">
            Coverage {{ r.coverage?.analyzedBlocks }}/{{ r.coverage?.blocks }} blocks{{ r.coverage?.complete ? "" : " (incomplete)" }} ·
            {{ r.budget?.requests }}/{{ r.budget?.maxRequests }} AI requests · {{ r.budget?.totalTokens | number }} tokens{{ r.budget?.cachedResponses ? " · " + r.budget?.cachedResponses + " from cache" : "" }}
            @if (q.rejectedUnverifiable) { · {{ q.rejectedUnverifiable }} AI item(s) rejected: source not found }
          </p>
          @if (r.coverage?.note) { <p class="form-error small">{{ r.coverage?.note }}</p> }
        }

        @if (d.summary; as s) {
          <div class="summary-card">
            <h3>Summary <small>{{ s.generatedBy.deterministic ? "assembled from validated findings" : s.generatedBy.model }}</small></h3>
            @if (s.summary) { <p>{{ s.summary }}</p> }
            @if (s.keyPoints.length) { <ul>@for (k of s.keyPoints; track $index) { <li>{{ k }}</li> }</ul> }
            @if (s.actions.length) {
              <h4>Recommended actions</h4>
              <ol class="actions">@for (a of s.actions; track $index) { <li [attr.data-priority]="a.priority"><span>{{ a.priority }}</span> {{ a.text }}</li> }</ol>
            }
          </div>
        }

        @if (findings().length) {
          <div class="group-tabs" role="tablist">
            @for (g of groups; track g.id) {
              @let n = groupCount(g.categories);
              @if (g.id === "all" || n) {
                <button role="tab" [class.active]="group() === g.id" [attr.aria-selected]="group() === g.id" (click)="group.set(g.id)">{{ g.label }} <small>{{ n }}</small></button>
              }
            }
          </div>
          <div class="finding-list">
            @for (f of shown(); track f.id) { <app-finding-card [finding]="f" (jump)="jumpTo($event)" /> }
          </div>
        } @else if (!active() && r.status !== "failed") {
          <p class="muted">No findings were reported for this version.</p>
        }
        <p class="muted small"><a routerLink="/verification" [queryParams]="{ run: r.id }">Open in Verification Center</a> · <a routerLink="/agents" [queryParams]="{ run: r.id }">Agent pipeline</a></p>
      } @else {
        <form class="analysis-config" (submit)="$event.preventDefault(); start()">
          <h3><svg [lucideIcon]="i.Bot" [size]="18" /> Analyze this document</h3>
          <div class="mode-cards" role="radiogroup" aria-label="Analysis mode">
            @for (m of modes; track m.id) {
              <label [class.active]="mode() === m.id">
                <input type="radio" name="mode" [value]="m.id" [checked]="mode() === m.id" (change)="mode.set(m.id)" />
                <b>{{ m.label }}</b><small>{{ m.text }}</small>
              </label>
            }
          </div>
          @if (mode() === "targeted") {
            <fieldset class="task-list">
              <legend>Tasks (dependencies are added automatically)</legend>
              @for (t of taskOptions; track t.id) {
                <label><input type="checkbox" [checked]="tasks().includes(t.id)" (change)="toggleTask(t.id)" /> {{ t.label }}</label>
              }
            </fieldset>
          }
          @if (mode() !== "quick") {
            <label class="check"><input type="checkbox" [(ngModel)]="research" name="research" /> External fact-checking (Tavily web search, at most 2 short public claims; no personal data)</label>
          }
          <div class="consent">
            <svg [lucideIcon]="i.Shield" [size]="16" />
            <div>
              <p><b>The document text will be sent to free external AI providers:</b> Google Gemini and Groq{{ mode() !== "quick" ? ", and OpenRouter (free models) for independent verification" : "" }}{{ research && mode() !== "quick" ? "; short public claims to Tavily" : "" }}. Nothing is sent without this confirmation, and the document is never modified.</p>
              <label class="check"><input type="checkbox" [(ngModel)]="consent" name="consent" /> I confirm this document may be sent to these providers.</label>
            </div>
          </div>
          @if (error()) { <p class="form-error">{{ error() }}</p> }
          <div class="row-actions">
            <button class="primary-button" type="submit" [disabled]="!consent || starting() || (mode() === 'targeted' && !tasks().length)"><svg [lucideIcon]="i.Play" [size]="16" /> {{ starting() ? "Starting…" : "Start analysis" }}</button>
            @if (d) { <button type="button" class="secondary-button" (click)="configuring.set(false)">Back to results</button> }
          </div>
        </form>
      }
      @if (loadError()) { <p class="form-error">{{ loadError() }}</p> }
    </section>
  `,
})
export class AnalysisPanelComponent implements OnDestroy {
  documentId = input.required<string>();
  jump = output<string>();
  private svc = inject(AnalysisService);
  i = { Bot: LucideBot, Play: LucidePlay, Retry: LucideRotateCw, Stop: LucideSquare, Alert: LucideTriangleAlert, Info: LucideInfo, Shield: LucideShieldCheck };
  groups = GROUPS;
  taskOptions = TASKS;
  modes: { id: Mode; label: string; text: string }[] = [
    { id: "quick", label: "Quick", text: "Facts, writing, contradictions, missing info · ~2 AI requests" },
    { id: "deep", label: "Deep", text: "All agents + independent verification and AI synthesis · ≤8 requests" },
    { id: "targeted", label: "Targeted", text: "Only the tasks you select, plus their dependencies" },
  ];
  detail = signal<RunDetail | null>(null);
  findings = signal<Finding[]>([]);
  configuring = signal(false);
  mode = signal<Mode>("quick");
  tasks = signal<Task[]>(["contradictions"]);
  research = false;
  consent = false;
  starting = signal(false);
  error = signal("");
  loadError = signal("");
  group = signal("all");
  active = computed(() => ACTIVE_RUN.includes(this.liveRun()?.status ?? this.detail()?.run.status ?? ""));
  liveRun = computed((): ProgressEvent | undefined => {
    const id = this.detail()?.run.id;
    return id ? this.svc.live()[id] : undefined;
  });
  shown = computed(() => {
    const g = GROUPS.find((x) => x.id === this.group())!;
    return this.findings().filter((f) => !g.categories.length || g.categories.includes(f.category));
  });
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      const id = this.documentId();
      untracked(() => void this.loadLatest(id));
    });
    // Refresh on genuine backend events for this document.
    effect(() => {
      this.svc.changes();
      untracked(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.refresh(), 300);
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.timer);
  }
  liveAgent(agent: string): ProgressEvent | undefined {
    const id = this.detail()?.run.id;
    return id ? this.svc.agentLive()[id]?.[agent] : undefined;
  }
  agentName = (a: string) => AGENT_NAMES[a] ?? a;
  modeName = (m: string) => m[0].toUpperCase() + m.slice(1);
  groupCount = (cats: string[]) => this.findings().filter((f) => !cats.length || cats.includes(f.category)).length;
  toggleTask(t: Task) {
    this.tasks.update((all) => (all.includes(t) ? all.filter((x) => x !== t) : [...all, t]));
  }
  jumpTo(e: Evidence) {
    this.jump.emit(e.blockId);
  }

  private async loadLatest(documentId: string) {
    try {
      const { items } = await this.svc.list(documentId, 1);
      if (items[0]) await this.load(items[0].id);
      else {
        this.detail.set(null);
        this.findings.set([]);
        this.configuring.set(true);
      }
      this.loadError.set("");
    } catch (e) {
      this.loadError.set(DocumentsService.message(e, "Analyses could not be loaded."));
    }
  }
  private async load(runId: string) {
    const [detail, findings] = await Promise.all([this.svc.get(runId), this.svc.findings(runId)]);
    findings.items.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
    this.detail.set(detail);
    this.findings.set(findings.items);
    this.configuring.set(false);
  }
  private async refresh() {
    const id = this.detail()?.run.id;
    if (id && !this.configuring()) await this.load(id).catch(() => undefined);
  }
  async start() {
    if (!this.consent) return;
    this.starting.set(true);
    this.error.set("");
    try {
      const { run } = await this.svc.start({
        documentId: this.documentId(),
        mode: this.mode(),
        ...(this.mode() === "targeted" ? { tasks: this.tasks() } : {}),
        research: this.research && this.mode() !== "quick",
        consent: true,
      });
      this.consent = false;
      await this.load(run.id);
    } catch (e) {
      this.error.set(DocumentsService.message(e, "The analysis could not be started."));
    } finally {
      this.starting.set(false);
    }
  }
  async cancel() {
    const id = this.detail()?.run.id;
    if (id) await this.svc.cancel(id).catch((e) => this.error.set(DocumentsService.message(e)));
    await this.refresh();
  }
  async retry() {
    const id = this.detail()?.run.id;
    if (!id) return;
    try {
      await this.svc.retry(id);
      await this.load(id);
    } catch (e) {
      this.loadError.set(DocumentsService.message(e, "The analysis could not be retried."));
    }
  }
}
