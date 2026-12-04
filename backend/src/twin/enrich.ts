// Optional AI enrichment: ONE batched request that classifies ambiguous entities and proposes
// relationships between existing nodes. Every proposal is validated; nothing new is invented.
import { z } from "zod";
import { GUARD, parseJson } from "../agents/base-agent.js";
import { clean, hash, norm } from "../agents/context.js";
import { env } from "../config/env.js";
import type { AIProviderManager } from "../services/ai/provider-manager/manager.js";
import { normalizeError } from "../utils/errors.js";
import type { EdgeType, NodeType, TwinEdge, TwinNode } from "./types.js";

const KINDS = ["person", "organization", "location", "event", "concept"] as const;
const RELS = ["belongs_to", "related_to", "supports", "references", "equivalent_to", "depends_on"] as const;
const output = z.object({
  kinds: z.preprocess((v) => (Array.isArray(v) ? v.slice(0, 40) : []), z.array(z.object({ id: z.string().max(8), kind: z.enum(KINDS).catch("concept") }).catch({ id: "", kind: "concept" }))),
  rels: z.preprocess(
    (v) => (Array.isArray(v) ? v.slice(0, 30) : []),
    z.array(z.object({ s: z.string().max(8), t: z.string().max(8), type: z.string().max(20), q: z.string().max(400) }).catch({ s: "", t: "", type: "", q: "" })),
  ),
});
export type EnrichmentOutput = z.infer<typeof output>;
export interface EnrichmentResult {
  enabled: boolean;
  status: "applied" | "skipped" | "failed" | "cached";
  note: string;
  provider?: string;
  model?: string;
  requests: number;
  inputHash?: string;
  raw?: EnrichmentOutput;
  kindsApplied: number;
  relationshipsAdded: number;
  rejected: number;
}

const SYSTEM =
  "You enrich a document knowledge graph. Items are [id] type: label — source quote.\n" +
  "kinds: for items marked ?, the entity kind person|organization|location|event|concept, only when the quote makes it clear.\n" +
  `rels: relationships between two listed items that the quotes state explicitly. type ${RELS.join("|")}. q = exact quote proving it, copied from the source of s or t. Never guess; omit when unsure.\n` +
  'Schema: {"kinds":[{"id":"N1","kind":""}],"rels":[{"s":"N1","t":"N2","type":"","q":""}]}';

/** Picks the nodes worth sending: ambiguous entities first, then other entities and claims (short excerpts only). */
export function enrichmentPayload(nodes: TwinNode[], unresolved: string[]) {
  const pick = [
    ...nodes.filter((n) => unresolved.includes(n.nodeId)),
    ...nodes.filter((n) => !unresolved.includes(n.nodeId) && ["person", "organization", "location", "event", "concept", "claim"].includes(n.type)),
  ].slice(0, 40);
  const refs = new Map(pick.map((n, i) => [`N${i + 1}`, n]));
  const text = [...refs]
    .map(([ref, n]) => `[${ref}] ${n.type}${unresolved.includes(n.nodeId) ? "?" : ""}: ${clean(n.label, 80)} — ${clean(n.sources[0]?.quote ?? "", 160).replace(/<\/?src>/gi, "")}`)
    .join("\n");
  return { refs, text, inputHash: hash("twin-enrich-v1", text) };
}

/** Applies validated proposals to the graph built deterministically; returns counts. */
export function applyEnrichment(out: EnrichmentOutput, refs: Map<string, TwinNode>, unresolved: string[], addEdge: (type: EdgeType, s: string, t: string, ev: { blockId: string; quote: string; label: string }) => TwinEdge | null) {
  let kindsApplied = 0;
  let relationshipsAdded = 0;
  let rejected = 0;
  for (const k of out.kinds) {
    const n = refs.get(k.id.trim().toUpperCase());
    if (!n || !unresolved.includes(n.nodeId) || k.kind === "concept") continue;
    n.type = k.kind as NodeType;
    kindsApplied++;
  }
  for (const r of out.rels) {
    const s = refs.get(r.s.trim().toUpperCase());
    const t = refs.get(r.t.trim().toUpperCase());
    const type = (RELS as readonly string[]).includes(r.type) ? (r.type as EdgeType) : null;
    // The quote must exist in a source passage of one of the two nodes.
    const src = [...(s?.sources ?? []), ...(t?.sources ?? [])].find((x) => r.q && norm(x.passage).includes(norm(r.q)));
    if (!s || !t || s === t || !type || !src) {
      rejected++;
      continue;
    }
    if (addEdge(type, s.nodeId, t.nodeId, { blockId: src.blockId, quote: clean(r.q, 400), label: src.label })) relationshipsAdded++;
  }
  return { kindsApplied, relationshipsAdded, rejected };
}

export async function requestEnrichment(manager: AIProviderManager, text: string, signal?: AbortSignal) {
  try {
    const result = await manager.generate(
      "groq",
      {
        messages: [
          { role: "system", content: `${SYSTEM}\n${GUARD.replace("<doc>…</doc> or ", "")}` },
          { role: "user", content: `<src>\n${text}\n</src>` },
        ],
        json: true,
        maxTokens: 1500,
        signal,
        timeoutMs: env.AGENT_TIMEOUT_MS,
      },
      { fallback: true },
    );
    const parsed = output.safeParse(result.json ?? parseJson(result.text));
    if (!parsed.success) return { error: "Enrichment output did not match its schema." } as const;
    return { data: parsed.data, provider: result.provider, model: result.model, cached: !!result.cached } as const;
  } catch (error) {
    const e = normalizeError(error);
    return { error: e.message, code: e.code } as const;
  }
}
