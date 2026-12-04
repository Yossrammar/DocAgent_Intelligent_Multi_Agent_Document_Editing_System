import { Component, OnDestroy, computed, effect, inject, input, signal, untracked } from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { HttpErrorResponse } from "@angular/common/http";
import {
  LucideArrowRight,
  LucideCheck,
  LucideDynamicIcon,
  LucideGitCompare,
  LucideOrbit,
  LucideRefreshCw,
  LucideSearch,
  LucideShieldCheck,
  LucideTriangleAlert,
  LucideX,
} from "@lucide/angular";
import { DocumentsService } from "../documents/documents.service";
import { CATEGORY_NAMES } from "../analysis/analysis.service";
import {
  EDGE_TYPE_NAMES,
  NODE_TYPE_NAMES,
  OPERATION_SYMBOL,
  TwinService,
  VERIFICATION_NAMES,
  VERIFICATION_TONE,
  type Comparison,
  type Freshness,
  type Integrity,
  type NodeDetail,
  type Twin,
  type TwinEdge,
  type TwinNode,
  type TwinProgress,
} from "./twin.service";

type Tab = "facts" | "relations" | "calculations" | "versions" | "integrity";
const CHECK_NAMES: Record<string, string> = {
  uniqueNodeIds: "Unique node IDs",
  validEndpoints: "Valid relationship endpoints",
  supportedTypes: "Supported node and relationship types",
  validSources: "Valid source references",
  noDuplicateRelationships: "No duplicate relationships",
  conflictsLinked: "Conflicting values linked, never merged",
  acyclicCalculations: "No cyclic calculation dependencies",
  validCalculations: "Valid operands, units and operations",
  versionConsistent: "Document version consistency",
  originsDistinguishable: "Explicit and inferred kept distinct",
};

@Component({
  selector: "app-twin",
  imports: [LucideDynamicIcon, FormsModule, RouterLink, DatePipe, DecimalPipe],
  template: `
    <section class="page-heading">
      <div>
        <div class="eyebrow">DIGITAL TWIN</div>
        <h1>Digital Twin<span class="title-dot">.</span></h1>
        <p>A versioned, source-linked model of each document: facts, entities, relationships and calculations, built from validated analysis results.</p>
      </div>
      @if (docs().length) {
        <label class="lib-select twin-doc-select"><span class="sr-only">Document</span>
          <select [ngModel]="docId()" (ngModelChange)="selectDoc($event)" aria-label="Document">
            @if (docId() && !inList()) { <option [value]="docId()">{{ twin()?.documentTitle || "Selected document" }}</option> }
            @for (t of docs(); track t.id) { <option [value]="t.documentId">{{ t.documentTitle }} · twin v{{ t.version }}{{ t.stale ? " · stale" : "" }}</option> }
          </select>
        </label>
      }
    </section>

    @if (error()) { <div class="state-card error"><svg [lucideIcon]="i.Warn" [size]="20" /><div><b>Digital Twin unavailable</b><p>{{ error() }}</p></div></div> }

    @if (twin(); as t) {
      @if (freshness()?.stale) {
        <div class="twin-banner warn" role="status">
          <svg [lucideIcon]="i.Warn" [size]="18" />
          <div><b>This Digital Twin is stale.</b> {{ freshness()!.reasons.join(" ") }}</div>
          @if (freshness()!.newerAnalysisId) {
            <button class="primary-button small" (click)="generate()" [disabled]="busy()"><svg [lucideIcon]="i.Refresh" [size]="14" /> Regenerate</button>
          } @else {
            <a class="secondary-button small" [routerLink]="['/studio', t.documentId]">Analyze the current version</a>
          }
        </div>
      } @else if (freshness()?.newerAnalysisId) {
        <div class="twin-banner" role="status"><svg [lucideIcon]="i.Refresh" [size]="18" /><div>A newer analysis of this version is available.</div><button class="secondary-button small" (click)="generate()" [disabled]="busy()">Regenerate</button></div>
      }
      @if (viewingOld()) { <div class="twin-banner"><svg [lucideIcon]="i.Compare" [size]="18" /><div>Viewing snapshot v{{ t.version }} (read-only).</div><button class="secondary-button small" (click)="loadDoc(t.documentId)">Back to the latest</button></div> }
      @if (busy() || progress()?.status === "generating") { <p class="muted small" aria-live="polite">{{ progress()?.message ?? "Generating…" }}</p> }

      <div class="twin-identity">
        <div>
          <span class="badge online"><svg [lucideIcon]="i.Orbit" [size]="12" /> Twin v{{ t.version }}</span>
          <h2><a [routerLink]="['/studio', t.documentId]">{{ t.documentTitle }}</a></h2>
          <p class="muted small">Document version {{ t.documentVersion }} · {{ t.analysis?.mode }} analysis ({{ t.analysis?.status }}) · generated {{ t.generatedAt | date: "MMM d, y, HH:mm" }} in {{ t.durationMs ?? 0 }} ms · {{ t.enrichment?.requests ? t.enrichment!.requests + " AI request (enrichment)" : "no AI request" }}</p>
        </div>
        <span class="badge" [class.online]="t.integrity?.valid" [class.danger]="!t.integrity?.valid"><svg [lucideIcon]="t.integrity?.valid ? i.Shield : i.Warn" [size]="12" /> Integrity {{ t.integrity?.valid ? "valid" : "issues" }}</span>
      </div>

      @if (t.statistics; as s) {
        <div class="twin-metrics">
          <div><b>{{ s.facts }}</b><span>Facts</span></div>
          <div><b>{{ s.entities }}</b><span>Entities</span></div>
          <div><b>{{ s.relationships }}</b><span>Relationships</span></div>
          <div [class.bad]="s.contradictions > 0"><b>{{ s.contradictions }}</b><span>Contradictions</span></div>
          <div><b>{{ s.calculations }}</b><span>Calculations · {{ s.calculationDependencies }} dependencies</span></div>
          <div class="ok"><b>{{ s.verified }}</b><span>Verified (checks or sources)</span></div>
          <div [class.warn]="s.unresolved > 0"><b>{{ s.unresolved }}</b><span>Unresolved / contradicted</span></div>
          <div><b>{{ coveragePct() }}</b><span>Analysis coverage{{ t.coverage?.complete ? "" : " · limited" }}</span></div>
        </div>
      }
      @if (t.coverage?.notes?.length) {
        <ul class="twin-notes">@for (n of t.coverage!.notes; track n) { <li>{{ n }}</li> }</ul>
      }
      <p class="muted small twin-disclaimer">Verification labels describe how a value was checked. “Source-verified” means the quote exists in the document; model agreement is never treated as factual proof. <a routerLink="/knowledge-graph">Explore the knowledge graph and simulate changes.</a></p>

      <div class="group-tabs wide" role="tablist">
        @for (x of tabs; track x.id) {
          <button role="tab" [class.active]="tab() === x.id" [attr.aria-selected]="tab() === x.id" (click)="setTab(x.id)">{{ x.label }}</button>
        }
      </div>

      @switch (tab()) {
        @case ("facts") {
          <div class="twin-explorer">
            <div class="twin-list">
              <div class="twin-filters">
                <label class="twin-search"><svg [lucideIcon]="i.Search" [size]="15" /><input type="search" placeholder="Search facts, entities, values…" [ngModel]="query()" (ngModelChange)="search($event)" aria-label="Search facts" /></label>
                <select [ngModel]="verification()" (ngModelChange)="verification.set($event); loadNodes(1)" aria-label="Verification">
                  <option value="">Any verification</option>
                  @for (v of verificationOptions; track v) { <option [value]="v">{{ vName(v) }}</option> }
                </select>
              </div>
              <div class="sev-filter" role="group" aria-label="Node type">
                <button [class.active]="!nodeType()" (click)="setType('')">All <small>{{ t.statistics?.nodes }}</small></button>
                @for (k of typeCounts(); track k[0]) { <button [class.active]="nodeType() === k[0]" (click)="setType(k[0])">{{ typeName(k[0]) }} <small>{{ k[1] }}</small></button> }
              </div>
              <ul class="node-list">
                @for (n of nodes(); track n.nodeId) {
                  <li>
                    <button [class.active]="detail()?.node?.nodeId === n.nodeId" (click)="openNode(n.nodeId)">
                      <span class="node-type" [attr.data-type]="n.type">{{ typeName(n.type) }}</span>
                      <b>{{ n.label }}</b>
                      @if (n.normalized && n.type !== "concept") { <span class="node-value">{{ n.normalized }}</span> }
                      <span class="state" [class]="'state ' + tone(n.verification)">{{ vName(n.verification) }}</span>
                    </button>
                  </li>
                } @empty { <li class="muted small">{{ nodesLoading() ? "Loading facts…" : "No facts match." }}</li> }
              </ul>
              @if (nodeTotal() > pageSize) {
                <div class="pager"><button class="secondary-button small" [disabled]="nodePage() <= 1" (click)="loadNodes(nodePage() - 1)">Previous</button><span>{{ nodePage() }} / {{ pages(nodeTotal()) }}</span><button class="secondary-button small" [disabled]="nodePage() >= pages(nodeTotal())" (click)="loadNodes(nodePage() + 1)">Next</button></div>
              }
            </div>
            <aside class="twin-detail" aria-live="polite">
              @if (detail(); as d) {
                <header>
                  <span class="node-type" [attr.data-type]="d.node.type">{{ typeName(d.node.type) }}</span>
                  <button class="icon-button" (click)="detail.set(null)" aria-label="Close details"><svg [lucideIcon]="i.X" [size]="16" /></button>
                </header>
                <h3>{{ d.node.label }}</h3>
                @if (d.node.normalized) { <p class="node-big">{{ d.node.normalized }}</p> }
                <dl class="facts compact">
                  <div><dt>Verification</dt><dd><span [class]="'state ' + tone(d.node.verification)">{{ vName(d.node.verification) }}</span></dd></div>
                  <div><dt>Origin</dt><dd>{{ d.node.origin }} · {{ d.node.derivation }}</dd></div>
                  @if (d.node.aliases.length) { <div><dt>Also written</dt><dd>{{ d.node.aliases.join(", ") }}</dd></div> }
                  <div><dt>Node ID</dt><dd class="mono">{{ d.node.nodeId }}</dd></div>
                </dl>
                @if (d.node.calculation; as c) {
                  <div class="calc-box" [class.bad]="!c.consistent">
                    <b>{{ c.consistent ? "Calculation consistent" : "Calculation inconsistent" }}</b>
                    <p>{{ formula(c.operation, c.operandValues) }} = {{ c.expected | number: "1.0-6" }}{{ c.unit ? " " + c.unit : "" }} · stated {{ c.declaredValue | number: "1.0-6" }}</p>
                  </div>
                }
                <h4>Sources ({{ d.node.sources.length }})</h4>
                <ul class="source-list">
                  @for (s of d.node.sources; track $index) {
                    <li>
                      <div class="source-head"><a [routerLink]="['/studio', twin()!.documentId]" [queryParams]="{ block: s.blockId }">{{ s.label }}</a>@if (s.page) { <span>page {{ s.page }}</span> }<span class="state" [class.warn]="s.currentState === 'edited' || s.currentState === 'removed'">{{ stateName(s.currentState) }}</span></div>
                      <q>{{ s.quote }}</q>
                      <details><summary>Source passage (version {{ s.documentVersion }})</summary><p>{{ s.passage }}</p></details>
                    </li>
                  }
                </ul>
                @if (d.relationships.length) {
                  <h4>Relationships ({{ d.relationships.length }})</h4>
                  <ul class="rel-list">
                    @for (r of d.relationships; track r.edgeId) {
                      <li [attr.data-type]="r.type">
                        <span class="rel-type">{{ r.direction === "outgoing" ? "" : "← " }}{{ edgeName(r.type) }}{{ r.direction === "outgoing" ? " →" : "" }}</span>
                        @if (r.other) { <button class="link" (click)="openNode(r.other.nodeId)">{{ r.other.label }}@if (r.other.normalized && r.other.type !== "concept") { · {{ r.other.normalized }} }</button> }
                        <small>{{ r.origin }} · {{ r.derivation }}{{ r.calculation ? " · operand " + (r.calculation.operandIndex + 1) + "/" + r.calculation.operandCount : "" }}</small>
                        @if (r.note) { <small class="note">{{ r.note }}</small> }
                      </li>
                    }
                  </ul>
                }
                @if (d.dependencies.upstream.length || d.dependencies.downstream.length) {
                  <h4>Calculation dependencies</h4>
                  @if (d.dependencies.upstream.length) { <p class="small">Depends on: @for (u of d.dependencies.upstream; track u.nodeId) { <button class="chip" (click)="openNode(u.nodeId)">{{ u.label }}</button> }</p> }
                  @if (d.dependencies.downstream.length) { <p class="small">Affects: @for (u of d.dependencies.downstream; track u.nodeId) { <button class="chip" (click)="openNode(u.nodeId)">{{ u.label }}</button> }</p> }
                }
                @if (d.findings.length) {
                  <h4>Related findings ({{ d.findings.length }})</h4>
                  <ul class="rel-list">
                    @for (f of d.findings; track f.fid) {
                      <li><span class="sev" [attr.data-severity]="f.severity">{{ f.severity }}</span> <b>{{ f.title }}</b> <small>{{ catName(f.category) }}@if (f.verification) { · verification: {{ f.verification.status }} }@if (f.research) { · web: {{ f.research.verdict }} }</small></li>
                    }
                  </ul>
                  <a class="small" [routerLink]="['/verification']" [queryParams]="{ run: twin()!.analysisRunId }">Open in Verification Center</a>
                }
              } @else {
                <p class="muted small">Select a fact to see its sources, relationships, findings and dependencies.</p>
              }
            </aside>
          </div>
        }
        @case ("relations") {
          <div class="twin-filters">
            <div class="sev-filter" role="group" aria-label="Relationship type">
              <button [class.active]="!edgeType()" (click)="setEdgeType('')">All <small>{{ t.statistics?.edges }}</small></button>
              @for (k of edgeCounts(); track k[0]) { <button [class.active]="edgeType() === k[0]" (click)="setEdgeType(k[0])">{{ edgeName(k[0]) }} <small>{{ k[1] }}</small></button> }
            </div>
            <select [ngModel]="edgeOrigin()" (ngModelChange)="edgeOrigin.set($event); loadEdges(1)" aria-label="Origin">
              <option value="">Explicit and inferred</option><option value="explicit">Explicit only</option><option value="inferred">Inferred only</option>
            </select>
          </div>
          <ul class="edge-list">
            @for (e of edges(); track e.edgeId) {
              <li [attr.data-type]="e.type">
                <button class="link" (click)="openNode(e.source, true)">{{ e.sourceNode?.label }}</button>
                <span class="rel-type">{{ edgeName(e.type) }} <svg [lucideIcon]="i.Arrow" [size]="13" /></span>
                <button class="link" (click)="openNode(e.target, true)">{{ e.targetNode?.label }}</button>
                <span class="edge-meta"><span [class]="'state ' + tone(e.verification)">{{ vName(e.verification) }}</span> {{ e.origin }} · {{ e.derivation }}</span>
                @if (e.note) { <small class="note">{{ e.note }}</small> }
                @if (e.evidence[0]) { <small class="evidence-line"><a [routerLink]="['/studio', t.documentId]" [queryParams]="{ block: e.evidence[0].blockId }">{{ e.evidence[0].label }}</a> “{{ e.evidence[0].quote }}”</small> }
              </li>
            } @empty { <li class="muted small">No relationships match.</li> }
          </ul>
          @if (edgeTotal() > pageSize) {
            <div class="pager"><button class="secondary-button small" [disabled]="edgePage() <= 1" (click)="loadEdges(edgePage() - 1)">Previous</button><span>{{ edgePage() }} / {{ pages(edgeTotal()) }}</span><button class="secondary-button small" [disabled]="edgePage() >= pages(edgeTotal())" (click)="loadEdges(edgePage() + 1)">Next</button></div>
          }
        }
        @case ("calculations") {
          <div class="calc-grid">
            @for (c of calculations(); track c.node.nodeId) {
              <article class="calc-card" [class.bad]="!c.node.calculation!.consistent">
                <header><span [class]="'state ' + (c.node.calculation!.consistent ? 'ok' : 'bad')">{{ c.node.calculation!.consistent ? "Consistent" : "Inconsistent" }}</span><small>{{ c.node.calculation!.operation }}</small></header>
                <h4>{{ c.node.label }}</h4>
                <div class="formula">
                  @for (o of c.operands; track o.nodeId; let last = $last) {
                    <button class="chip" (click)="openNode(o.nodeId, true)">{{ o.label }} <b>{{ o.normalized }}</b></button>@if (!last) { <span class="op">{{ symbol(c.node.calculation!.operation) }}</span> }
                  }
                  <span class="op">=</span><b>{{ c.node.normalized }}</b>
                </div>
                <p class="small">Stated in the document: @if (c.declared) { <button class="chip" (click)="openNode(c.declared.nodeId, true)">{{ c.declared.label }} <b>{{ c.declared.normalized }}</b></button> }</p>
              </article>
            } @empty { <p class="muted">No calculations were found in the analysis{{ t.coverage?.calculationsAvailable ? "" : " (it predates calculation capture; re-run the analysis)" }}.</p> }
          </div>
        }
        @case ("versions") {
          <div class="version-layout">
            <ul class="version-list">
              @for (v of versions(); track v.id) {
                <li [class.active]="v.id === t.id">
                  <label class="check"><input type="checkbox" [checked]="compareIds().includes(v.id)" (change)="toggleCompare(v.id)" [disabled]="v.status !== 'completed'" /> <b>Twin v{{ v.version }}</b></label>
                  <small>doc v{{ v.documentVersion }} · {{ v.status }} · {{ v.generatedAt || v.createdAt | date: "MMM d, HH:mm" }} · {{ v.statistics?.nodes ?? 0 }} nodes</small>
                  @if (v.id !== t.id && v.status === "completed") { <button class="link small" (click)="viewVersion(v.id)">View</button> }
                </li>
              }
            </ul>
            <div>
              <button class="primary-button small" [disabled]="compareIds().length !== 2" (click)="compare()"><svg [lucideIcon]="i.Compare" [size]="14" /> Compare selected versions</button>
              @if (comparison(); as c) {
                <p class="small">v{{ c.from.version }} (doc v{{ c.from.documentVersion }}) → v{{ c.to.version }} (doc v{{ c.to.documentVersion }})</p>
                <div class="twin-metrics small-metrics">
                  <div class="ok"><b>{{ c.summary.added }}</b><span>Added</span></div>
                  <div class="bad"><b>{{ c.summary.removed }}</b><span>Removed</span></div>
                  <div class="warn"><b>{{ c.summary.modified }}</b><span>Modified</span></div>
                  <div><b>{{ c.summary.unchanged }}</b><span>Unchanged</span></div>
                  <div><b>+{{ c.summary.edgesAdded }} / −{{ c.summary.edgesRemoved }}</b><span>Relationships</span></div>
                </div>
                @if (c.modified.length) { <h4>Modified</h4><ul class="diff-list">@for (m of c.modified; track m.after.nodeId) { <li><b>{{ m.label }}</b> <del>{{ m.before.normalized }}</del> → <ins>{{ m.after.normalized }}</ins></li> }</ul> }
                @if (c.added.length) { <h4>Added</h4><ul class="diff-list">@for (n of c.added; track n.nodeId) { <li><ins>+</ins> {{ typeName(n.type) }} · {{ n.label }}@if (n.normalized) { · {{ n.normalized }} }</li> }</ul> }
                @if (c.removed.length) { <h4>Removed</h4><ul class="diff-list">@for (n of c.removed; track n.nodeId) { <li><del>−</del> {{ typeName(n.type) }} · {{ n.label }}@if (n.normalized) { · {{ n.normalized }} }</li> }</ul> }
              } @else if (versions().length < 2) {
                <p class="muted small">Only one version so far. Edit the document, analyze the new version and regenerate to compare.</p>
              }
            </div>
          </div>
        }
        @case ("integrity") {
          @if (integrity(); as r) {
            <p class="small">Re-validated {{ r.checkedAt | date: "HH:mm:ss" }} against the current document.</p>
            <ul class="check-list">
              @for (k of checkKeys(r); track k) { <li [class.ok]="r.checks[k]" [class.bad]="!r.checks[k]"><svg [lucideIcon]="r.checks[k] ? i.Check : i.X" [size]="15" /> {{ checkName(k) }}</li> }
            </ul>
            @for (e of r.errors; track e.code) { <p class="form-error small"><b>{{ e.code }}</b> {{ e.message }}</p> }
            @for (w of r.warnings; track w.code) { <p class="twin-warn small"><b>{{ w.code }}</b> {{ w.message }}</p> }
            @if (r.cycles.length) { <p class="small">Cycles: {{ r.cycles.length }}</p> }
          } @else { <p class="muted small">Validating…</p> }
        }
      }
    } @else if (!loading()) {
      <div class="empty-state">
        <div class="empty-orb"><svg [lucideIcon]="i.Orbit" [size]="30" /></div>
        <h2>{{ docId() ? "No Digital Twin for this document yet" : "No Digital Twin yet" }}</h2>
        <p>Analyze a document in the Studio, then generate its Digital Twin. Generation reuses the validated analysis and needs no additional AI request.</p>
        @if (docId()) {
          <label class="check twin-enrich"><input type="checkbox" [(ngModel)]="enrich" /> Optional AI enrichment: classify ambiguous entities and propose relationships (one request; short excerpts only)</label>
          @if (enrich) { <label class="check twin-enrich"><input type="checkbox" [(ngModel)]="consent" /> I confirm short excerpts may be sent to a free external AI provider.</label> }
          <button class="primary-button" (click)="generate()" [disabled]="busy() || (enrich && !consent)"><svg [lucideIcon]="i.Orbit" [size]="16" /> Generate Digital Twin</button>
          @if (needsAnalysis()) { <a class="secondary-button" [routerLink]="['/studio', docId()]">Open the Studio to analyze</a> }
        } @else {
          <a class="primary-button" routerLink="/documents">Choose a document</a>
        }
      </div>
    }
  `,
})
export class TwinComponent implements OnDestroy {
  doc = input<string>();
  node = input<string>();
  private svc = inject(TwinService);
  i = {
    Orbit: LucideOrbit,
    Warn: LucideTriangleAlert,
    Refresh: LucideRefreshCw,
    Search: LucideSearch,
    X: LucideX,
    Arrow: LucideArrowRight,
    Compare: LucideGitCompare,
    Shield: LucideShieldCheck,
    Check: LucideCheck,
  };
  tabs: { id: Tab; label: string }[] = [
    { id: "facts", label: "Fact explorer" },
    { id: "relations", label: "Relationships" },
    { id: "calculations", label: "Calculations" },
    { id: "versions", label: "Versions" },
    { id: "integrity", label: "Integrity" },
  ];
  verificationOptions = Object.keys(VERIFICATION_NAMES);
  pageSize = 50;
  docs = signal<Twin[]>([]);
  docId = signal("");
  twin = signal<Twin | null>(null);
  freshness = signal<Freshness | null>(null);
  viewingOld = signal(false);
  versions = signal<Twin[]>([]);
  tab = signal<Tab>("facts");
  loading = signal(true);
  busy = signal(false);
  error = signal("");
  needsAnalysis = signal(false);
  enrich = false;
  consent = false;
  query = signal("");
  nodeType = signal("");
  verification = signal("");
  nodes = signal<TwinNode[]>([]);
  nodeTotal = signal(0);
  nodePage = signal(1);
  detail = signal<NodeDetail | null>(null);
  edgeType = signal("");
  edgeOrigin = signal("");
  edges = signal<TwinEdge[]>([]);
  edgeTotal = signal(0);
  edgePage = signal(1);
  calcEdges = signal<TwinEdge[]>([]);
  calcNodes = signal<TwinNode[]>([]);
  compareIds = signal<string[]>([]);
  comparison = signal<Comparison | null>(null);
  integrity = signal<(Integrity & { checkedAt: string }) | null>(null);
  progress = computed((): TwinProgress | undefined => this.svc.progress()[this.docId()]);
  inList = computed(() => this.docs().some((d) => d.documentId === this.docId()));
  typeCounts = computed(() => Object.entries(this.twin()?.statistics?.byNodeType ?? {}).sort((a, b) => b[1] - a[1]));
  edgeCounts = computed(() => Object.entries(this.twin()?.statistics?.byEdgeType ?? {}).sort((a, b) => b[1] - a[1]));
  coveragePct = computed(() => {
    const a = this.twin()?.coverage?.analysis;
    return a && a.blocks ? `${Math.round((a.analyzedBlocks / a.blocks) * 100)}%` : "—";
  });
  calculations = computed(() => {
    const byEdge = this.calcEdges();
    const label = new Map(byEdge.flatMap((e) => [e.sourceNode, e.targetNode]).filter((n) => !!n).map((n) => [n!.nodeId, n!]));
    return this.calcNodes().map((node) => ({
      node,
      operands: node.calculation!.operands.map((id) => label.get(id) ?? { nodeId: id, label: id, type: "quantity" as const, normalized: "" }),
      declared: label.get(node.calculation!.declared),
    }));
  });
  private searchTimer?: ReturnType<typeof setTimeout>;
  private reloadTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    void this.init();
    let first = true;
    effect(() => {
      this.svc.changes();
      if (first) {
        first = false;
        return;
      }
      untracked(() => {
        clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => this.docId() && !this.viewingOld() && void this.loadDoc(this.docId(), true), 400);
      });
    });
  }
  ngOnDestroy() {
    clearTimeout(this.searchTimer);
    clearTimeout(this.reloadTimer);
  }
  typeName = (t: string) => NODE_TYPE_NAMES[t] ?? t;
  edgeName = (t: string) => EDGE_TYPE_NAMES[t] ?? t;
  vName = (v: string) => VERIFICATION_NAMES[v] ?? v;
  tone = (v: string) => VERIFICATION_TONE[v] ?? "muted";
  catName = (c: string) => CATEGORY_NAMES[c] ?? c;
  checkName = (k: string) => CHECK_NAMES[k] ?? k;
  checkKeys = (r: Integrity) => Object.keys(r.checks);
  symbol = (op: string) => OPERATION_SYMBOL[op] ?? op;
  pages = (total: number) => Math.max(1, Math.ceil(total / this.pageSize));
  stateName = (s?: string) => ({ unchanged: "unchanged", quote_present: "quote still present", edited: "edited since", removed: "removed since" })[s ?? ""] ?? "";
  formula = (op: string, values: number[]) => values.join(` ${this.symbol(op)} `);

  private async init() {
    try {
      const { items } = await this.svc.latest();
      this.docs.set(items);
      const id = this.doc() || items[0]?.documentId;
      if (id) await this.loadDoc(id);
    } catch (e) {
      this.error.set(DocumentsService.message(e, "Digital Twins could not be loaded."));
    } finally {
      this.loading.set(false);
    }
    const n = this.node();
    if (n && this.twin()) await this.openNode(n);
  }
  async selectDoc(id: string) {
    this.detail.set(null);
    await this.loadDoc(id);
  }
  async loadDoc(id: string, quiet = false) {
    this.docId.set(id);
    this.viewingOld.set(false);
    try {
      const r = await this.svc.current(id);
      if (r.twin && r.freshness) this.show(r.twin, r.freshness, quiet);
      else {
        this.twin.set(null);
        this.versions.set([]);
      }
      this.error.set("");
    } catch (e) {
      if (!quiet) this.error.set(DocumentsService.message(e, "The Digital Twin could not be loaded."));
    }
    this.versions.set((await this.svc.versions(id).catch(() => ({ items: [] }))).items);
  }
  async viewVersion(twinId: string) {
    const r = await this.svc.get(twinId);
    this.show(r.twin, r.freshness, false);
    this.viewingOld.set(true);
  }
  private show(twin: Twin, freshness: Freshness, quiet: boolean) {
    const changed = this.twin()?.id !== twin.id;
    this.twin.set(twin);
    this.freshness.set(freshness);
    if (changed || !quiet) {
      if (changed) this.detail.set(null);
      this.comparison.set(null);
      this.integrity.set(null);
      void this.loadTab();
    }
  }
  setTab(t: Tab) {
    this.tab.set(t);
    void this.loadTab();
  }
  private async loadTab() {
    const t = this.twin();
    if (!t) return;
    try {
      if (this.tab() === "facts") await this.loadNodes(1);
      if (this.tab() === "relations") await this.loadEdges(1);
      if (this.tab() === "calculations") {
        const [nodes, edges] = await Promise.all([
          this.svc.nodes(t.id, { type: "calculated_value", limit: 200 }),
          this.svc.edges(t.id, { type: "calculated_from,equivalent_to,contradicts", limit: 200 }),
        ]);
        this.calcNodes.set(nodes.items);
        this.calcEdges.set(edges.items);
      }
      if (this.tab() === "integrity") this.integrity.set(await this.svc.validate(t.id));
    } catch (e) {
      this.error.set(DocumentsService.message(e, "Digital Twin data could not be loaded."));
    }
  }
  nodesLoading = signal(true);
  private nodeSeq = 0;
  async loadNodes(page: number) {
    const t = this.twin();
    if (!t) return;
    const seq = ++this.nodeSeq;
    this.nodesLoading.set(true);
    const r = await this.svc.nodes(t.id, { type: this.nodeType() || undefined, verification: this.verification() || undefined, q: this.query() || undefined, page, limit: this.pageSize }).finally(() => seq === this.nodeSeq && this.nodesLoading.set(false));
    if (seq !== this.nodeSeq) return; // a newer filter/search request superseded this one
    this.nodes.set(r.items);
    this.nodeTotal.set(r.total);
    this.nodePage.set(page);
  }
  async loadEdges(page: number) {
    const t = this.twin();
    if (!t) return;
    const r = await this.svc.edges(t.id, { type: this.edgeType() || undefined, origin: this.edgeOrigin() || undefined, page, limit: this.pageSize });
    this.edges.set(r.items);
    this.edgeTotal.set(r.total);
    this.edgePage.set(page);
  }
  search(q: string) {
    this.query.set(q);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.loadNodes(1), 300);
  }
  setType(t: string) {
    this.nodeType.set(t);
    void this.loadNodes(1);
  }
  setEdgeType(t: string) {
    this.edgeType.set(t);
    void this.loadEdges(1);
  }
  async openNode(nodeId: string, switchTab = false) {
    const t = this.twin();
    if (!t) return;
    if (switchTab && this.tab() !== "facts") {
      this.tab.set("facts");
      void this.loadNodes(1);
    }
    try {
      this.detail.set(await this.svc.node(t.id, nodeId));
    } catch (e) {
      this.error.set(DocumentsService.message(e, "Fact details could not be loaded."));
    }
  }
  toggleCompare(id: string) {
    this.compareIds.update((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all.slice(-1), id]));
  }
  async compare() {
    const [a, b] = this.compareIds();
    try {
      this.comparison.set(await this.svc.compare(a, b));
    } catch (e) {
      this.error.set(DocumentsService.message(e, "Versions could not be compared."));
    }
  }
  async generate() {
    const id = this.docId();
    if (!id) return;
    this.busy.set(true);
    this.needsAnalysis.set(false);
    try {
      await this.svc.generate(id, { enrich: this.enrich, ...(this.enrich ? { consent: this.consent } : {}) });
      this.docs.set((await this.svc.latest()).items);
      await this.loadDoc(id);
      this.error.set("");
    } catch (e) {
      const code = e instanceof HttpErrorResponse ? e.error?.error?.code : "";
      this.needsAnalysis.set(["ANALYSIS_REQUIRED", "ANALYSIS_OUTDATED"].includes(code));
      this.error.set(DocumentsService.message(e, "The Digital Twin could not be generated."));
    } finally {
      this.busy.set(false);
    }
  }
}
