import { Component, OnDestroy, computed, effect, inject, input, signal, untracked } from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { LucideDynamicIcon, LucideBot, LucideBrain, LucidePenLine, LucideSwords, LucideCircleHelp, LucideGlobe, LucideShieldCheck, LucideScale, LucideFileText, LucideArrowRight } from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { ACTIVE_RUN, AGENT_NAMES, AnalysisService, type AgentCard, type Execution, type ProgressEvent, type Run, type RunDetail } from "./analysis.service";

const ICONS = {
  analysis: LucideBrain,
  writing: LucidePenLine,
  devils_advocate: LucideSwords,
  completion: LucideCircleHelp,
  research: LucideGlobe,
  verification: LucideShieldCheck,
  consensus: LucideScale,
  synthesis: LucideFileText,
  default: LucideBot,
} as const;
const PIPELINE: { label: string; agents: string[]; note?: string }[] = [
  { label: "Analysis", agents: ["analysis"], note: "+ deterministic validation" },
  { label: "Review", agents: ["writing", "devils_advocate", "completion"], note: "one shared request" },
  { label: "Research", agents: ["research"], note: "opt-in" },
  { label: "Verification", agents: ["verification"] },
  { label: "Consensus", agents: ["consensus"] },
  { label: "Synthesis", agents: ["synthesis"] },
];

@Component({
  selector: "app-agents",
  imports: [LucideDynamicIcon, FormsModule, RouterLink, DatePipe, DecimalPipe],
  template: `
    <section class="page-heading">
      <div>
        <div class="eyebrow">MULTI-AGENT ENGINE</div>
        <h1>AI Agents<span class="title-dot">.</span></h1>
        <p>Eight specialised agents on free-tier models. Provider, model, duration and findings below are recorded from real executions.</p>
      </div>
    </section>
    <section class="analysis-page">
      @if (error()) { <div class="state-card error"><svg [lucideIcon]="i.Bot" [size]="20" /><div><b>Agents unavailable</b><p>{{ error() }}</p></div></div> }

      <div class="agent-grid">
        @for (a of cards(); track a.id) {
          @let ex = execution(a.id);
          @let last = ex ?? a.stats?.last;
          <article class="agent-card" [attr.data-status]="live(a.id)?.agentStatus ?? ex?.status ?? 'idle'">
            <header>
              <span class="agent-icon"><svg [lucideIcon]="icon(a.id)" [size]="20" /></span>
              <div><h3>{{ a.name }}</h3><small>{{ a.role }}</small></div>
            </header>
            <dl>
              <div><dt>Preferred</dt><dd>{{ a.provider }}</dd></div>
              <div><dt>Actual model</dt><dd>{{ last?.model ? (last?.provider + " · " + last?.model) : a.provider === "deterministic" ? "Deterministic (no AI)" : "—" }}</dd></div>
              <div><dt>Status</dt><dd class="st">{{ live(a.id)?.agentStatus ?? ex?.status ?? "No run yet" }}</dd></div>
              <div><dt>Duration</dt><dd>@let ms = last?.durationMs; {{ ms != null ? (ms / 1000 | number: "1.1-1") + " s" : "—" }}</dd></div>
              <div><dt>Findings</dt><dd>{{ last?.findings ?? "—" }}</dd></div>
              @if (a.stats) { <div><dt>All runs</dt><dd>{{ a.stats.completed }} ok · {{ a.stats.failed }} failed · {{ a.stats.findings }} findings</dd></div> }
            </dl>
            @if (ex?.note) { <p class="note">{{ ex?.note }}</p> }
            @if (ex?.error) { <p class="form-error small">{{ ex?.error?.code }}: {{ ex?.error?.message }}</p> }
          </article>
        }
      </div>

      <div class="pipeline-card">
        <div class="pipeline-top">
          <h2>Execution pipeline</h2>
          @if (runs().length) {
            <select [ngModel]="selected()" (ngModelChange)="select($event)" aria-label="Analysis run">
              @for (r of runs(); track r.id) { <option [value]="r.id">{{ r.documentTitle || "Document" }} · {{ r.mode }} · {{ r.createdAt | date: "MMM d, HH:mm" }} · {{ r.status }}</option> }
            </select>
          }
        </div>
        @if (detail(); as d) {
          <p class="muted small">
            <a [routerLink]="['/studio', d.run.documentId]">{{ d.run.documentTitle }}</a> · version {{ d.run.documentVersion }} · {{ d.run.status }}{{ d.run.outdated ? " · outdated" : "" }}
            @if (d.run.budget) { · {{ d.run.budget.requests }}/{{ d.run.budget.maxRequests }} AI requests · {{ d.run.budget.totalTokens | number }} tokens }
            @if (d.run.durationMs) { · {{ d.run.durationMs / 1000 | number: "1.1-1" }} s }
          </p>
          <ol class="pipeline-flow">
            @for (s of pipeline; track s.label) {
              <li>
                <h4>{{ s.label }} @if (s.note) { <small>{{ s.note }}</small> }</h4>
                @for (id of s.agents; track id) {
                  @let e = execution(id);
                  @let st = live(id)?.agentStatus ?? e?.status ?? "pending";
                  <div class="flow-agent" [attr.data-status]="st">
                    <i></i><b>{{ name(id) }}</b>
                    <small>{{ st }}{{ e?.model ? " · " + e?.model : "" }}{{ e?.sharedRequest ? " · shared" : "" }}{{ e?.cached ? " · cache" : "" }}</small>
                  </div>
                }
              </li>
              @if (!$last) { <li class="arrow" aria-hidden="true"><svg [lucideIcon]="i.Arrow" [size]="16" /></li> }
            }
          </ol>
          @if (activeRun()) { <p class="muted small">{{ liveRun()?.message ?? d.run.message }}</p> }
        } @else if (!loading()) {
          <div class="empty-state"><div class="empty-orb"><svg [lucideIcon]="i.Bot" [size]="30" /></div><h2>No analysis yet</h2><p>Open a document in the Studio and choose “AI analysis”. Nothing is sent to an AI provider without your confirmation.</p><a class="primary-button" routerLink="/documents">Choose a document</a></div>
        }
      </div>
    </section>
  `,
})
export class AgentsComponent implements OnDestroy {
  run = input<string>();
  private svc = inject(AnalysisService);
  i = { Bot: LucideBot, Arrow: LucideArrowRight };
  pipeline = PIPELINE;
  cards = signal<AgentCard[]>([]);
  runs = signal<Run[]>([]);
  selected = signal<string>("");
  detail = signal<RunDetail | null>(null);
  error = signal("");
  loading = signal(true);
  liveRun = computed((): ProgressEvent | undefined => this.svc.live()[this.selected()]);
  activeRun = computed(() => ACTIVE_RUN.includes(this.liveRun()?.status ?? this.detail()?.run.status ?? ""));
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    void this.load();
    effect(() => {
      this.svc.changes();
      untracked(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.load(true), 400);
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.timer);
  }
  icon = (id: string) => ICONS[(id in ICONS ? id : "default") as keyof typeof ICONS];
  name = (id: string) => AGENT_NAMES[id] ?? id;
  execution(agent: string): Execution | undefined {
    return this.detail()?.agents.find((a) => a.agent === agent);
  }
  live(agent: string): ProgressEvent | undefined {
    return this.svc.agentLive()[this.selected()]?.[agent];
  }
  async select(id: string) {
    this.selected.set(id);
    this.detail.set(await this.svc.get(id).catch(() => null));
  }
  private async load(quiet = false) {
    try {
      const [cards, runs] = await Promise.all([this.svc.agents(), this.svc.list(undefined, 15)]);
      this.cards.set(cards.items);
      this.runs.set(runs.items);
      const wanted = this.selected() || this.run() || runs.items[0]?.id;
      if (wanted) await this.select(wanted);
      this.error.set("");
    } catch (e) {
      if (!quiet) this.error.set(DocumentsService.message(e, "Agent data could not be loaded."));
    } finally {
      this.loading.set(false);
    }
  }
}
