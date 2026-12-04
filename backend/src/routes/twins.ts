import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { EDGE_TYPES, NODE_TYPES, ORIGINS, VERIFICATION } from "../twin/types.js";
import { twins } from "../twin/twin-service.js";

const csv = (values: readonly string[]) =>
  z
    .string()
    .max(400)
    .refine((v) => v.split(",").every((x) => values.includes(x)), "Invalid filter.")
    .optional();
const page = { page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(200).default(50) };
const generateSchema = z
  .object({ analysisId: z.string().regex(/^[a-f\d]{24}$/i).optional(), enrich: z.boolean().default(false), consent: z.boolean().optional() })
  .strict();
const nodesSchema = z.object({ ...page, type: csv(NODE_TYPES), verification: csv(VERIFICATION), origin: z.enum(ORIGINS).optional(), q: z.string().trim().max(120).optional() }).strict();
const edgesSchema = z
  .object({ ...page, type: csv(EDGE_TYPES), origin: z.enum(ORIGINS).optional(), derivation: z.enum(["analysis", "deterministic", "enrichment"]).optional(), node: z.string().max(40).optional() })
  .strict();
const generateLimiter = rateLimit({
  windowMs: 60000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "RATE_LIMITED", message: "Too many Digital Twin generations. Wait a minute.", state: "rate_limited" } },
});
const p = (req: { params: Record<string, unknown> }, key: string) => String(req.params[key]);

/** Mounted under /api/documents. */
export const documentTwinRouter = Router();
documentTwinRouter.post("/:id/twin", generateLimiter, async (req, res) => {
  const result = await twins.generate(p(req, "id"), generateSchema.parse(req.body ?? {}));
  res.status(result.reused ? 200 : 201).json(result);
});
documentTwinRouter.get("/:id/twin", async (req, res) => {
  res.json(await twins.current(p(req, "id")));
});
documentTwinRouter.get("/:id/twins", async (req, res) => {
  res.json(await twins.list(p(req, "id")));
});

/** Mounted under /api/twins. */
export const twinRouter = Router();
twinRouter.get("/", async (req, res) => {
  res.json(await twins.latest(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).strict().parse(req.query).limit));
});
twinRouter.get("/:id", async (req, res) => {
  res.json(await twins.get(p(req, "id")));
});
twinRouter.get("/:id/nodes", async (req, res) => {
  res.json(await twins.nodes(p(req, "id"), nodesSchema.parse(req.query)));
});
twinRouter.get("/:id/nodes/:nodeId", async (req, res) => {
  res.json(await twins.node(p(req, "id"), z.string().max(40).parse(req.params.nodeId)));
});
twinRouter.get("/:id/edges", async (req, res) => {
  res.json(await twins.edges(p(req, "id"), edgesSchema.parse(req.query)));
});
twinRouter.get("/:id/statistics", async (req, res) => {
  res.json(await twins.statistics(p(req, "id")));
});
twinRouter.get("/:id/validate", async (req, res) => {
  res.json(await twins.validate(p(req, "id")));
});
twinRouter.get("/:id/compare/:versionId", async (req, res) => {
  res.json(await twins.compare(p(req, "id"), z.string().max(40).parse(req.params.versionId)));
});
