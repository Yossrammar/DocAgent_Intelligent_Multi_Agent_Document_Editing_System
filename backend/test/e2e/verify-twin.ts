// Live Phase 4 verification against the running backend and MongoDB Atlas.
// AI usage: one facts-only analysis per document version (2 requests) + one optional enrichment request.
// Twin generation itself is deterministic and must not call any AI provider.
// Usage: npm run verify:twin   (add -- --no-enrich to skip the enrichment request)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const BASE = process.env.DOCPULSE_API ?? "http://127.0.0.1:3000";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const withEnrichment = !process.argv.includes("--no-enrich");
export const TWIN_DOCUMENT = `# Forum Jeunesse 2026 — budget

Le Forum Jeunesse est organisé par l'Association Horizon à Sfax.

Participants : 100 personnes inscrites. Frais d'inscription : 20 TND par participant.

Recettes : 2000 TND (participants × frais d'inscription). Dépenses : 1500 TND. Bénéfice : 500 TND (recettes − dépenses).

Selon le rapport final, le forum a accueilli 120 participants.

Le forum commencera le 12 mai 2026 et se terminera le 14 mai 2026.`;

const results: { check: string; ok: boolean; detail?: unknown }[] = [];
const record = (check: string, ok: boolean, detail?: unknown) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${check}${!ok && detail !== undefined ? `  → ${JSON.stringify(detail).slice(0, 500)}` : ""}`);
};
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:4200" };
async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch(BASE + path, { method, headers: H, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any };
}
const usage = async () => (await api("/api/ai/usage")).body.totalRequests as number;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function analyze(docId: string) {
  const r = await api("/api/analyses", "POST", { documentId: docId, mode: "targeted", tasks: ["facts"], consent: true });
  for (let i = 0; i < 200; i++) {
    const d = (await api(`/api/analyses/${r.body.run.id}`)).body;
    if (!["queued", "running"].includes(d.run.status)) return d;
    await sleep(1000);
  }
  throw new Error("analysis timeout");
}

const events: any[] = [];
const socket = io(BASE, { transports: ["websocket"] });
socket.on("twin:progress", (e) => events.push(e));
await new Promise<void>((r) => socket.on("connect", () => r()));

// ----- document + analysis (version 1) -----
const created = await api("/api/documents/text", "POST", { title: "e2e-twin-test", content: TWIN_DOCUMENT, allowDuplicate: true });
const docId = created.body.document.id;
for (let i = 0; i < 60 && (await api(`/api/documents/${docId}/status`)).body.status !== "completed"; i++) await sleep(500);
const noAnalysis = await api(`/api/documents/${docId}/twin`, "POST", {});
record("Twin requires a validated analysis (409 ANALYSIS_REQUIRED)", noAnalysis.status === 409 && noAnalysis.body.error.code === "ANALYSIS_REQUIRED", noAnalysis.body);
const u0 = await usage();
const a1 = await analyze(docId);
const u1 = await usage();
console.log(`      analysis v1: ${a1.run.status}, ${u1 - u0} provider request(s), ${a1.run.quality?.facts} facts, provider ${a1.agents.find((x: any) => x.agent === "analysis")?.provider}`);
record("Facts-only analysis completed", ["completed", "partial"].includes(a1.run.status) && a1.run.quality.facts > 0, a1.run);

// ----- generation (no AI) -----
const g1 = await api(`/api/documents/${docId}/twin`, "POST", {});
const u2 = await usage();
record("Digital Twin generated (201)", g1.status === 201 && g1.body.twin.status === "completed", g1.body);
record("Generation made no additional AI request", u2 === u1, { before: u1, after: u2 });
const t1 = g1.body.twin;
console.log(`      twin v${t1.version}: ${t1.statistics.nodes} nodes, ${t1.statistics.edges} edges in ${t1.durationMs} ms; types ${JSON.stringify(t1.statistics.byNodeType)}`);
record("Integrity valid at generation", t1.integrity.valid === true, t1.integrity.errors);
record("Socket.IO generation progress (stages → completed)", events.some((e) => e.twinId === t1.id && e.stage === "graph") && events.some((e) => e.twinId === t1.id && e.status === "completed"), events.map((e) => e.stage));
const again = await api(`/api/documents/${docId}/twin`, "POST", {});
record("Duplicate generation prevented (same content + analysis → reused)", again.status === 200 && again.body.reused === true && again.body.twin.id === t1.id);

const all: any[] = (await api(`/api/twins/${t1.id}/nodes?limit=200`)).body.items;
const edges: any[] = (await api(`/api/twins/${t1.id}/edges?limit=200`)).body.items;
const byId = new Map(all.map((n) => [n.nodeId, n]));
const num = (v: number) => all.filter((n) => n.value === v && ["quantity", "financial_value"].includes(n.type));
record("Normalized values and units (20 TND, 2,000 TND)", num(20).some((n) => n.unit === "TND" && n.normalized === "20 TND") && num(2000).some((n) => n.unit === "TND"), [...num(20), ...num(2000)]);
const p100 = num(100)[0];
const p120 = num(120)[0];
record("Conflicting participant counts kept as separate nodes", !!p100 && !!p120 && p100.nodeId !== p120.nodeId, { p100, p120 });
const contra = edges.find((e) => e.type === "contradicts" && p100 && p120 && [e.source, e.target].includes(p100.nodeId) && [e.source, e.target].includes(p120.nodeId));
record("…linked by a contradiction relationship, both marked contradicted", !!contra && p100.verification === "contradicted" && p120.verification === "contradicted", edges.filter((e) => e.type === "contradicts"));
const calcs = all.filter((n) => n.type === "calculated_value");
const product = calcs.find((n) => n.calculation.operation === "product");
const difference = calcs.find((n) => n.calculation.operation === "difference");
record("Participants × Fee → Revenue represented with operand references", !!product && product.calculation.operandValues.join() === "100,20" && byId.get(product.calculation.declared)?.value === 2000 && product.calculation.consistent, calcs.map((c) => c.calculation));
record("Revenue − Expenses → Profit represented", !!difference && difference.calculation.operandValues.join() === "2000,1500" && byId.get(difference.calculation.declared)?.value === 500, calcs.map((c) => c.calculation));
record(
  "calculated_from edges carry operand order",
  !!product && edges.filter((e) => e.type === "calculated_from" && e.source === product.nodeId).map((e) => `${e.calculation.operandIndex}:${byId.get(e.target)?.value}`).sort().join() === "0:100,1:20",
);
record("Every node traceable to a source block of version 1", all.every((n) => n.sources.length && n.sources.every((s: any) => s.documentVersion === 1 && s.passage.toLowerCase().includes(s.quote.toLowerCase()))));
record("Explicit and inferred relationships distinguishable", edges.every((e) => ["explicit", "inferred"].includes(e.origin) && e.derivation));
const org = all.find((n) => n.type === "organization" && /horizon/i.test(n.label));
record("Named entities resolved to typed nodes (organization / event from verbatim names)", !!org || all.some((n) => n.type === "event" && /forum/i.test(n.label)), all.filter((n) => ["person", "organization", "location", "event", "concept"].includes(n.type)).map((n) => `${n.type}:${n.label}`));

if (p100) {
  const d = (await api(`/api/twins/${t1.id}/nodes/${p100.nodeId}`)).body;
  record(
    "Fact details: source passage and state, contradictory evidence (findings when the analysis produced any)",
    d.node.sources[0].currentState === "unchanged" && d.node.sources[0].passage.includes("100") && d.relationships.some((r: any) => r.type === "contradicts" && r.other?.nodeId === p120?.nodeId),
    { sources: d.node.sources, findings: d.findings.length, rels: d.relationships.map((r: any) => r.type) },
  );
  record("Dependency chain: participants affects the revenue calculation", !product || d.dependencies.downstream.some((x: any) => x.nodeId === product.nodeId), d.dependencies);
}
const filtered = (await api(`/api/twins/${t1.id}/nodes?type=financial_value&limit=2&page=1`)).body;
record("Node filtering and pagination", filtered.items.length <= 2 && filtered.items.every((n: any) => n.type === "financial_value") && filtered.total >= 3, filtered);
record("Search", (await api(`/api/twins/${t1.id}/nodes?q=horizon`)).body.items.some((n: any) => /horizon/i.test(n.label)));
record("Edge filtering by type and node", (await api(`/api/twins/${t1.id}/edges?type=calculated_from`)).body.items.every((e: any) => e.type === "calculated_from" && e.sourceNode && e.targetNode));
record("Invalid filters rejected (400)", (await api(`/api/twins/${t1.id}/nodes?type=evil`)).status === 400 && (await api(`/api/twins/zzz`)).status === 404);
const stats = (await api(`/api/twins/${t1.id}/statistics`)).body;
record("Statistics endpoint", stats.statistics.contradictions >= 1 && stats.statistics.calculations >= 2 && stats.integrity.valid === true, stats);
const v = (await api(`/api/twins/${t1.id}/validate`)).body;
record("Validate endpoint: all integrity checks pass", v.valid && Object.values(v.checks).every(Boolean), v);

// ----- edit → stale → re-analysis → version 2 → compare -----
const detail = (await api(`/api/documents/${docId}`)).body;
const edited = detail.content.currentText.replace("Dépenses : 1500 TND. Bénéfice : 500 TND", "Dépenses : 1200 TND. Bénéfice : 800 TND");
const saved = await api(`/api/documents/${docId}/content`, "PUT", { baseVersion: detail.document.version, content: edited });
record("Document edited", saved.status === 200, saved.body);
const cur = (await api(`/api/documents/${docId}/twin`)).body;
record("Stale twin detected (version and content hash)", cur.freshness.stale === true && /version 1 → 2/.test(cur.freshness.reasons.join(" ")), cur.freshness);
const outdated = await api(`/api/documents/${docId}/twin`, "POST", {});
record("No twin from an outdated analysis (409)", outdated.status === 409 && ["ANALYSIS_REQUIRED", "ANALYSIS_OUTDATED"].includes(outdated.body.error.code), outdated.body);
const vStale = (await api(`/api/twins/${t1.id}/validate`)).body;
record("Validation of the stale snapshot warns, snapshot unchanged", vStale.warnings.some((w: any) => w.code === "STALE_TWIN") && (await api(`/api/twins/${t1.id}/nodes?limit=200`)).body.total === all.length);
const u3 = await usage();
const a2 = await analyze(docId);
const g2 = await api(`/api/documents/${docId}/twin`, "POST", {});
const u4 = await usage();
console.log(`      analysis v2: ${a2.run.status}; generation + analysis used ${u4 - u3} provider request(s)`);
record("Regenerated after the change: twin v2 for document version 2", g2.status === 201 && g2.body.twin.version === 2 && g2.body.twin.documentVersion === 2, g2.body);
const t2 = g2.body.twin;
const cmp = (await api(`/api/twins/${t1.id}/compare/${t2.id}`)).body;
console.log(`      compare: ${JSON.stringify(cmp.summary)}; modified ${cmp.modified.map((m: any) => `${m.label}: ${m.before.normalized} → ${m.after.normalized}`).join("; ")}`);
const changedValues = [...cmp.modified.flatMap((m: any) => [m.before.value, m.after.value]), ...cmp.added.map((n: any) => n.value), ...cmp.removed.map((n: any) => n.value)];
record("Comparison reports the changed expenses and profit", [1500, 1200, 500, 800].every((x) => changedValues.includes(x)), cmp);
record("Unchanged facts keep stable node IDs across versions", cmp.summary.unchanged > 0 && (!p100 || (await api(`/api/twins/${t2.id}/nodes/${p100.nodeId}`)).status === 200));
record("Compare by version number", (await api(`/api/twins/${t2.id}/compare/1`)).body.from?.version === 1);
const versions = (await api(`/api/documents/${docId}/twins`)).body.items;
record("Version history (2 immutable snapshots)", versions.length === 2 && versions[1].id === t1.id && (await api(`/api/twins/${t1.id}`)).body.twin.statistics.nodes === t1.statistics.nodes);
record("Current twin is fresh", (await api(`/api/documents/${docId}/twin`)).body.freshness.stale === false);

// ----- optional AI enrichment (one batched request) -----
if (withEnrichment) {
  const refused = await api(`/api/documents/${docId}/twin`, "POST", { enrich: true });
  record("Enrichment requires explicit consent", refused.status === 400 && refused.body.error.code === "CONSENT_REQUIRED");
  const u5 = await usage();
  const e = await api(`/api/documents/${docId}/twin`, "POST", { enrich: true, consent: true });
  const u6 = await usage();
  const en = e.body.twin?.enrichment;
  console.log(`      enrichment: ${en?.status} · ${en?.note}`);
  record("Enrichment: at most one AI request, validated, graph still valid", e.status === 201 && u6 - u5 <= 1 && en.requests <= 1 && e.body.twin.integrity.valid, { status: e.status, used: u6 - u5, en, integrity: e.body.twin?.integrity });
  const enriched = (await api(`/api/twins/${e.body.twin.id}/edges?derivation=enrichment&limit=200`)).body.items;
  record("Enriched relationships marked inferred / unverified", enriched.every((x: any) => x.origin === "inferred" && x.verification === "unverified"), enriched);
  const again2 = await api(`/api/documents/${docId}/twin`, "POST", { enrich: true, consent: true });
  record("Enriched twin reused without a new request", again2.status === 200 && (await usage()) === u6);
}

// ----- deletion -----
await api(`/api/documents/${docId}`, "DELETE");
record("Deleting the document deletes its twins, nodes and edges", (await api(`/api/twins/${t1.id}`)).status === 404 && (await api(`/api/twins/${t2.id}/nodes`)).status === 404);
const total = (await usage()) - u0;
console.log(`      provider requests used by this verification: ${total}`);

socket.close();
const failed = results.filter((r) => !r.ok);
mkdirSync(join(root, ".cache"), { recursive: true });
writeFileSync(join(root, ".cache", "twin-verification.json"), JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, providerRequests: total, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
