import { Component, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { TwinService, type Twin, type TwinNode, type TwinEdge } from "./twin.service";
import { WorkflowService, type Simulation } from "../workflow/workflow.service";

@Component({
  selector: "app-graph",
  imports: [FormsModule, RouterLink],
  template: `
    <section class="page-heading"><div><div class="eyebrow">DIGITAL TWIN</div><h1>Knowledge Graph<span class="title-dot">.</span></h1><p>Explore source-linked facts and test numerical changes.</p></div></section>
    @if (error()) { <div class="state-card error">{{ error() }}</div> }
    @if (twins().length) {
      <label>Document <select [ngModel]="selectedId()" (ngModelChange)="select($event)">@for (t of twins(); track t.id) { <option [value]="t.id">{{ t.documentTitle || t.documentId }} · twin v{{ t.version }}</option> }</select></label>
    }
    @if (loading()) { <p class="muted">Loading graph…</p> }
    @if (twin(); as t) {
      @if (stale()) { <p class="twin-banner warn">This graph is from an older document version. <a [routerLink]="['/studio', t.documentId]">Open the current document</a>.</p> }
      @if (truncated()) { <p class="twin-banner warn">This graph is limited to the first 1,500 nodes and 3,000 relationships.</p> }
      <div class="twin-filters"><label class="twin-search">Search <input [ngModel]="query()" (ngModelChange)="query.set($event)" placeholder="Fact or entity" /></label><span>{{ visibleNodes().length }} nodes · {{ visibleEdges().length }} relationships</span></div>
      <div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(260px,1fr);gap:1rem;align-items:start">
        <div style="overflow:auto;background:#fff;border:1px solid #dcd9ec;border-radius:14px;min-height:540px">
          <svg [attr.viewBox]="'0 0 1000 620'" role="img" aria-label="Interactive knowledge graph" style="width:100%;min-width:600px;height:620px">
            @for (e of visibleEdges(); track e.edgeId) {
              <line [attr.x1]="point(e.source).x" [attr.y1]="point(e.source).y" [attr.x2]="point(e.target).x" [attr.y2]="point(e.target).y" stroke="#a9a1c7" stroke-width="1.5"><title>{{ e.type }}</title></line>
            }
            @for (n of visibleNodes(); track n.nodeId) {
              <g (click)="active.set(n)" (keydown.enter)="active.set(n)" tabindex="0" role="button" [attr.aria-label]="n.label" style="cursor:pointer">
                <circle [attr.cx]="point(n.nodeId).x" [attr.cy]="point(n.nodeId).y" r="24" [attr.fill]="active()?.nodeId === n.nodeId ? '#7c3aed' : n.type === 'calculated_value' ? '#0d9488' : '#4338ca'" />
                <text [attr.x]="point(n.nodeId).x" [attr.y]="point(n.nodeId).y + 4" fill="white" text-anchor="middle" font-size="11">{{ n.type.slice(0, 3) }}</text>
                <text [attr.x]="point(n.nodeId).x" [attr.y]="point(n.nodeId).y + 39" text-anchor="middle" font-size="11" fill="#24213c">{{ n.label.slice(0, 25) }}</text>
              </g>
            }
          </svg>
        </div>
        <aside class="twin-detail">
          @if (active(); as n) {
            <h3>{{ n.label }}</h3><p>{{ n.type }} · {{ n.verification }}</p>
            @if (n.value !== undefined) { <p><b>Value:</b> {{ n.value }} {{ n.unit || '' }}</p> }
            <h4>Source passages</h4>
            @for (s of n.sources; track s.blockId) { <p><a [routerLink]="['/studio', t.documentId]" [queryParams]="{block:s.blockId}">{{ s.label || s.blockId }}</a>: {{ s.quote }}</p> } @empty { <p class="muted">No direct source passage.</p> }
            @if (typeof n.value === 'number' && !stale()) {
              <label>Proposed value <input type="number" [ngModel]="newValue()" (ngModelChange)="newValue.set($event)" /></label>
              <button class="secondary-button small" (click)="simulate(n)" [disabled]="busy()">Simulate impact</button>
            }
          } @else { <p class="muted">Select a node to inspect its evidence and relationships.</p> }
          @if (simulation(); as s) {
            <h3>Before → after</h3>
            @for (c of s.changes; track c.nodeId) { <p>{{ c.label }}: {{ c.before }} → {{ c.after }} {{ c.unit || '' }}</p> }
            @for (issue of s.issues; track issue.code) { <p class="warn">{{ issue.message }}</p> }
            @if (s.passages.length && !stale()) { <button class="primary-button small" (click)="propose()" [disabled]="busy()">Create review proposals</button><p class="muted small">Changes require approval in the Studio Review tab.</p> }
          }
        </aside>
      </div>
    } @else if (!loading()) { <div class="state-card"><p>No Digital Twin yet. Analyze a document in the Studio, then generate its twin.</p><a class="primary-button" routerLink="/documents">Choose a document</a></div> }
  `,
})
export class GraphComponent {
  private twinsApi = inject(TwinService);
  private workflow = inject(WorkflowService);
  twins = signal<Twin[]>([]); selectedId = signal(""); twin = signal<Twin | null>(null);
  nodes = signal<TwinNode[]>([]); edges = signal<TwinEdge[]>([]); active = signal<TwinNode | null>(null);
  query = signal(""); newValue = signal<number | null>(null); simulation = signal<Simulation | null>(null);
  stale = signal(false); truncated = signal(false); loading = signal(true); busy = signal(false); error = signal("");
  visibleNodes = () => { const q = this.query().toLowerCase().trim(); const all = this.nodes(); if (!q) return all.slice(0, 80); const matches = all.filter(n => n.label.toLowerCase().includes(q) || n.type.includes(q)).slice(0, 80); const ids = new Set(matches.map(n => n.nodeId)); return all.filter(n => ids.has(n.nodeId) || this.edges().some(e => (ids.has(e.source) && e.target === n.nodeId) || (ids.has(e.target) && e.source === n.nodeId))).slice(0, 80); };
  visibleEdges = () => { const ids = new Set(this.visibleNodes().map(n => n.nodeId)); return this.edges().filter(e => ids.has(e.source) && ids.has(e.target)); };
  point(id: string) { const i = this.visibleNodes().findIndex(n => n.nodeId === id); const count = Math.max(1, this.visibleNodes().length); const angle = 2 * Math.PI * i / count; const ring = 140 + (i % 3) * 55; return { x: 500 + Math.cos(angle) * ring, y: 300 + Math.sin(angle) * ring }; }
  constructor() { void this.init(); }
  async init() { try { const r = await this.twinsApi.latest(); this.twins.set(r.items); if (r.items.length) await this.select(r.items[0].id); } catch (e) { this.error.set((e as Error).message); } finally { this.loading.set(false); } }
  async select(id: string) { this.selectedId.set(id); this.loading.set(true); this.active.set(null); this.simulation.set(null); this.error.set(""); try { const g = await this.workflow.graph(id); this.twin.set(g.twin); this.nodes.set(g.nodes); this.edges.set(g.edges); this.stale.set(g.freshness.stale); this.truncated.set(g.truncated); } catch (e) { this.error.set((e as Error).message); } finally { this.loading.set(false); } }
  async simulate(n: TwinNode) { if (this.newValue() === null || !Number.isFinite(Number(this.newValue()))) return; this.busy.set(true); this.error.set(""); try { this.simulation.set(await this.workflow.simulate(this.selectedId(), n.nodeId, Number(this.newValue()))); } catch (e) { this.error.set((e as Error).message); } finally { this.busy.set(false); } }
  async propose() { const s = this.simulation(); if (!s) return; this.busy.set(true); try { const result = await this.workflow.simulate(this.selectedId(), s.input.nodeId, s.input.after, true); this.simulation.set(result); this.error.set(result.rejected.length ? result.rejected.join("; ") : `${result.proposals.length} proposals added. Open the Studio Review tab to approve them.`); } catch (e) { this.error.set((e as Error).message); } finally { this.busy.set(false); } }
}
