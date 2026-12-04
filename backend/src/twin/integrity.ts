// Graph integrity, statistics and version comparison. Pure functions (no I/O, no AI).
import { norm } from "../agents/context.js";
import { compute, unitOf, withinTolerance } from "../agents/deterministic.js";
import { EDGE_TYPES, NODE_TYPES, ORIGINS, type IntegrityIssue, type IntegrityReport, type TwinEdge, type TwinNode } from "./types.js";

const DEPENDENCY = new Set(["calculated_from", "depends_on"]);
const TWO_OPERANDS = new Set(["difference", "quotient", "percentage", "percent_of"]);

/** Cycles in the calculation dependency graph (calculated_from + depends_on). */
export function findCycles(edges: Pick<TwinEdge, "type" | "source" | "target">[]) {
  const next = new Map<string, string[]>();
  for (const e of edges) if (DEPENDENCY.has(e.type)) next.set(e.source, [...(next.get(e.source) ?? []), e.target]);
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visit = (n: string) => {
    state.set(n, 1);
    stack.push(n);
    for (const m of next.get(n) ?? []) {
      if (state.get(m) === 1) {
        const cycle = stack.slice(stack.indexOf(m));
        const key = [...cycle].sort().join(">");
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!state.has(m)) visit(m);
    }
    stack.pop();
    state.set(n, 2);
  };
  for (const n of next.keys()) if (!state.has(n)) visit(n);
  return cycles;
}

export function validateGraph(
  nodes: TwinNode[],
  edges: TwinEdge[],
  context: { documentVersion: number; currentDocumentVersion?: number; blockIds?: Set<string>; findingIds?: Set<string> },
): IntegrityReport {
  const errors: IntegrityIssue[] = [];
  const warnings: IntegrityIssue[] = [];
  const byId = new Map<string, TwinNode>();
  const dupNodes = nodes.filter((n) => (byId.has(n.nodeId) ? true : (byId.set(n.nodeId, n), false)));
  if (dupNodes.length) errors.push({ code: "DUPLICATE_NODE_ID", message: `${dupNodes.length} duplicate node id(s).`, nodes: dupNodes.map((n) => n.nodeId) });

  const badNodeTypes = nodes.filter((n) => !(NODE_TYPES as readonly string[]).includes(n.type));
  if (badNodeTypes.length) errors.push({ code: "UNSUPPORTED_NODE_TYPE", message: "Unsupported node type.", nodes: badNodeTypes.map((n) => n.nodeId) });
  const badEdgeTypes = edges.filter((e) => !(EDGE_TYPES as readonly string[]).includes(e.type) || !(ORIGINS as readonly string[]).includes(e.origin));
  if (badEdgeTypes.length) errors.push({ code: "UNSUPPORTED_RELATIONSHIP", message: "Unsupported relationship type or origin.", edges: badEdgeTypes.map((e) => e.edgeId) });

  const dangling = edges.filter((e) => !byId.has(e.source) || !byId.has(e.target));
  if (dangling.length) errors.push({ code: "DANGLING_EDGE", message: `${dangling.length} relationship(s) point to missing nodes.`, edges: dangling.map((e) => e.edgeId) });

  const triples = new Map<string, string>();
  const dupEdges: string[] = [];
  for (const e of edges) {
    const key = `${e.type}|${e.source}|${e.target}|${e.calculation?.cid ?? ""}|${e.calculation?.operandIndex ?? ""}`;
    if (triples.has(key)) dupEdges.push(e.edgeId);
    else triples.set(key, e.edgeId);
  }
  if (dupEdges.length) errors.push({ code: "DUPLICATE_RELATIONSHIP", message: `${dupEdges.length} duplicate relationship(s).`, edges: dupEdges });

  // Every node must be traceable: a source whose quote occurs in its stored passage, from this twin's version.
  const untraceable = nodes.filter((n) => !n.sources.length || n.sources.some((s) => !s.blockId || (s.quote && !norm(s.passage).includes(norm(s.quote)))));
  if (untraceable.length) errors.push({ code: "INVALID_SOURCE", message: `${untraceable.length} node(s) without a verifiable source passage.`, nodes: untraceable.map((n) => n.nodeId) });
  const wrongVersion = nodes.filter((n) => n.sources.some((s) => s.documentVersion !== context.documentVersion));
  if (wrongVersion.length) errors.push({ code: "VERSION_MISMATCH", message: "Sources from another document version.", nodes: wrongVersion.map((n) => n.nodeId) });
  if (context.blockIds) {
    const missing = nodes.filter((n) => n.sources.some((s) => !context.blockIds!.has(s.blockId)));
    if (missing.length) warnings.push({ code: "SOURCE_CHANGED", message: `${missing.length} node(s) cite blocks that no longer exist in the current document; their stored passages remain available.`, nodes: missing.map((n) => n.nodeId) });
  }
  if (context.currentDocumentVersion !== undefined && context.currentDocumentVersion !== context.documentVersion)
    warnings.push({ code: "STALE_TWIN", message: `Built from version ${context.documentVersion}; the document is now at version ${context.currentDocumentVersion}.` });

  // Conflicting values must never be merged or left unlinked.
  const contradicts = new Set(edges.filter((e) => e.type === "contradicts").map((e) => [e.source, e.target].sort().join("|")));
  const groups = new Map<string, TwinNode[]>();
  for (const n of nodes) if (n.value !== undefined && n.type !== "calculated_value") groups.set(n.matchKey, [...(groups.get(n.matchKey) ?? []), n]);
  const silent: string[] = [];
  for (const g of groups.values())
    for (let i = 0; i < g.length; i++)
      for (let j = i + 1; j < g.length; j++)
        if (g[i].value !== g[j].value && !contradicts.has([g[i].nodeId, g[j].nodeId].sort().join("|"))) silent.push(g[i].nodeId, g[j].nodeId);
  if (silent.length) errors.push({ code: "UNLINKED_CONFLICT", message: "Conflicting values without a contradiction relationship.", nodes: [...new Set(silent)] });

  // Calculations: operands, units, operation types, recomputation with the deterministic engine.
  const invalidCalc: string[] = [];
  const reasons: string[] = [];
  for (const n of nodes.filter((x) => x.type === "calculated_value")) {
    const c = n.calculation;
    const fail = (r: string) => {
      invalidCalc.push(n.nodeId);
      reasons.push(`${n.label}: ${r}`);
    };
    if (!c) {
      fail("missing calculation metadata");
      continue;
    }
    const operands = c.operands.map((id) => byId.get(id));
    if (operands.some((o) => !o)) {
      fail("dangling operand reference");
      continue;
    }
    if (!byId.has(c.declared)) fail("dangling result reference");
    if (c.operandValues.length !== c.operands.length || c.operandValues.some((v) => !Number.isFinite(v)) || operands.some((o) => typeof o!.value !== "number"))
      fail("non-numeric operand");
    else if (TWO_OPERANDS.has(c.operation) ? c.operands.length !== 2 : c.operands.length < (c.operation === "average" ? 1 : 2)) fail(`wrong operand count for ${c.operation}`);
    else if (["sum", "difference", "average"].includes(c.operation) && new Set(operands.map((o) => unitOf(o!.unit) ?? "")).size > 1) fail("incompatible operand units");
    else {
      const expected = compute(c.operation, c.operandValues);
      if (expected === null) fail(`unsupported operation or division by zero (${c.operation})`);
      else if (!withinTolerance(expected, c.expected)) fail("stored result does not match recomputation");
      else if (withinTolerance(expected, c.declaredValue) !== c.consistent) fail("consistency flag does not match recomputation");
    }
    const from = edges.filter((e) => e.type === "calculated_from" && e.source === n.nodeId);
    if (from.length !== c.operands.length) fail("operand relationships do not match the calculation");
  }
  if (invalidCalc.length) errors.push({ code: "INVALID_CALCULATION", message: reasons.slice(0, 10).join("; "), nodes: [...new Set(invalidCalc)] });

  const cycles = findCycles(edges);
  if (cycles.length) errors.push({ code: "DEPENDENCY_CYCLE", message: `${cycles.length} cyclic calculation dependenc${cycles.length > 1 ? "ies" : "y"}.`, nodes: [...new Set(cycles.flat())] });

  if (context.findingIds) {
    const unknown = [...new Set([...nodes.flatMap((n) => n.findingIds), ...edges.flatMap((e) => e.findingIds)])].filter((f) => !context.findingIds!.has(f));
    if (unknown.length) warnings.push({ code: "UNKNOWN_FINDING", message: `${unknown.length} reference(s) to findings that no longer exist.` });
  }
  const inferredUnmarked = edges.filter((e) => e.origin === "explicit" && e.derivation === "enrichment");
  if (inferredUnmarked.length) errors.push({ code: "ORIGIN_MISMATCH", message: "AI-enriched relationships must be marked inferred.", edges: inferredUnmarked.map((e) => e.edgeId) });

  const codes = new Set(errors.map((e) => e.code));
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    cycles,
    checks: {
      uniqueNodeIds: !codes.has("DUPLICATE_NODE_ID"),
      validEndpoints: !codes.has("DANGLING_EDGE"),
      supportedTypes: !codes.has("UNSUPPORTED_NODE_TYPE") && !codes.has("UNSUPPORTED_RELATIONSHIP"),
      validSources: !codes.has("INVALID_SOURCE"),
      noDuplicateRelationships: !codes.has("DUPLICATE_RELATIONSHIP"),
      conflictsLinked: !codes.has("UNLINKED_CONFLICT"),
      acyclicCalculations: !codes.has("DEPENDENCY_CYCLE"),
      validCalculations: !codes.has("INVALID_CALCULATION"),
      versionConsistent: !codes.has("VERSION_MISMATCH"),
      originsDistinguishable: !codes.has("ORIGIN_MISMATCH"),
    },
  };
}

const ENTITY = new Set(["person", "organization", "location", "event", "concept"]);
export function statistics(nodes: TwinNode[], edges: TwinEdge[]) {
  const count = <T>(items: T[], key: (t: T) => string) => items.reduce<Record<string, number>>((acc, x) => ((acc[key(x)] = (acc[key(x)] ?? 0) + 1), acc), {});
  const verified = new Set(["consistent", "confirmed", "externally_supported"]);
  const unresolved = new Set(["contradicted", "disputed", "unresolved", "externally_refuted"]);
  return {
    nodes: nodes.length,
    edges: edges.length,
    facts: nodes.filter((n) => !ENTITY.has(n.type)).length,
    entities: nodes.filter((n) => ENTITY.has(n.type)).length,
    relationships: edges.length,
    contradictions: edges.filter((e) => e.type === "contradicts").length,
    calculations: nodes.filter((n) => n.type === "calculated_value").length,
    calculationDependencies: edges.filter((e) => e.type === "calculated_from" || e.type === "depends_on").length,
    verified: nodes.filter((n) => verified.has(n.verification)).length,
    unresolved: nodes.filter((n) => unresolved.has(n.verification)).length,
    sourceVerifiedOnly: nodes.filter((n) => n.verification === "source_verified").length,
    explicitEdges: edges.filter((e) => e.origin === "explicit").length,
    inferredEdges: edges.filter((e) => e.origin === "inferred").length,
    enrichedEdges: edges.filter((e) => e.derivation === "enrichment").length,
    sources: new Set(nodes.flatMap((n) => n.sources.map((s) => s.blockId))).size,
    byNodeType: count(nodes, (n) => n.type),
    byEdgeType: count(edges, (e) => e.type),
    byVerification: count(nodes, (n) => n.verification),
  };
}

type Lite = Pick<TwinNode, "nodeId" | "type" | "label" | "value" | "unit" | "normalized" | "matchKey" | "verification">;
/** Added, removed and modified facts between two twins (stable node ids; modified = same identity, new value). */
export function compareGraphs(a: { nodes: Lite[]; edges: Pick<TwinEdge, "edgeId" | "type" | "source" | "target">[] }, b: typeof a) {
  const aIds = new Map(a.nodes.map((n) => [n.nodeId, n]));
  const bIds = new Map(b.nodes.map((n) => [n.nodeId, n]));
  let removed = a.nodes.filter((n) => !bIds.has(n.nodeId));
  let added = b.nodes.filter((n) => !aIds.has(n.nodeId));
  const modified: { matchKey: string; type: string; label: string; before: Lite; after: Lite }[] = [];
  for (const r of [...removed]) {
    if (r.value === undefined) continue;
    const sameIdentity = (n: Lite) => n.matchKey === r.matchKey && n.type === r.type;
    // Only unambiguous 1:1 value changes count as modifications; conflicts stay as add/remove.
    const before = removed.filter(sameIdentity);
    const after = added.filter(sameIdentity);
    if (before.length === 1 && after.length === 1 && a.nodes.filter(sameIdentity).length === 1 && b.nodes.filter(sameIdentity).length === 1) {
      modified.push({ matchKey: r.matchKey, type: r.type, label: after[0].label, before: r, after: after[0] });
      removed = removed.filter((n) => n !== r);
      added = added.filter((n) => n !== after[0]);
    }
  }
  const aEdges = new Set(a.edges.map((e) => e.edgeId));
  const bEdges = new Set(b.edges.map((e) => e.edgeId));
  const changedVerification = b.nodes.filter((n) => aIds.has(n.nodeId) && aIds.get(n.nodeId)!.verification !== n.verification).map((n) => ({ nodeId: n.nodeId, label: n.label, before: aIds.get(n.nodeId)!.verification, after: n.verification }));
  return {
    summary: {
      added: added.length,
      removed: removed.length,
      modified: modified.length,
      unchanged: b.nodes.filter((n) => aIds.has(n.nodeId)).length,
      edgesAdded: b.edges.filter((e) => !aEdges.has(e.edgeId)).length,
      edgesRemoved: a.edges.filter((e) => !bEdges.has(e.edgeId)).length,
      verificationChanged: changedVerification.length,
    },
    added: added.slice(0, 200),
    removed: removed.slice(0, 200),
    modified: modified.slice(0, 200),
    verificationChanged: changedVerification.slice(0, 200),
  };
}
