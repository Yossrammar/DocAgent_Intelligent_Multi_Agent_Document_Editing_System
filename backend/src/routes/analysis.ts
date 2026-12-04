import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { ANALYSIS_MODES, ANALYSIS_TASKS, CATEGORIES, SEVERITIES } from "../agents/types.js";
import { orchestrator } from "../orchestrator/orchestrator.js";
import { AppError } from "../utils/errors.js";

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id.");
const startSchema = z
  .object({
    documentId: objectId,
    mode: z.enum(ANALYSIS_MODES),
    tasks: z.array(z.enum(ANALYSIS_TASKS)).max(ANALYSIS_TASKS.length).optional(),
    research: z.boolean().default(false),
    consent: z.literal(true),
    force: z.boolean().default(false),
  })
  .strict();
const listSchema = z.object({ documentId: objectId.optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const csv = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .max(300)
    .refine((v) => v.split(",").every((x) => (values as readonly string[]).includes(x)), "Invalid filter.")
    .optional();
const findingsSchema = z
  .object({ category: csv(CATEGORIES), severity: csv(SEVERITIES), status: csv(["open", "confirmed", "disputed", "dismissed"] as const) })
  .strict();

const limiter = (limit: number, message: string) =>
  rateLimit({ windowMs: 60000, limit, standardHeaders: "draft-8", legacyHeaders: false, message: { error: { code: "RATE_LIMITED", message, state: "rate_limited" } } });

export const analysisRouter = Router();
const id = (req: { params: Record<string, unknown> }) => String(req.params.runId);

analysisRouter.post("/", limiter(6, "Too many analyses started. Wait a minute."), async (req, res) => {
  // Explicit confirmation is required before any document text leaves this server.
  if ((req.body as { consent?: unknown } | undefined)?.consent !== true)
    throw new AppError("CONSENT_REQUIRED", "Confirm that the document text may be sent to the free external AI providers before analyzing.", 400);
  const input = startSchema.parse(req.body);
  if (input.mode === "targeted" && !input.tasks?.length) throw new AppError("NO_TASKS", "Targeted mode needs at least one task.", 400);
  const result = await orchestrator.start(input);
  res.status(result.reused ? 200 : 202).json(result);
});
analysisRouter.get("/", async (req, res) => {
  res.json(await orchestrator.list(listSchema.parse(req.query)));
});
analysisRouter.get("/agents", async (_req, res) => {
  res.json(await orchestrator.agents());
});
analysisRouter.get("/:runId", async (req, res) => {
  res.json(await orchestrator.get(id(req)));
});
analysisRouter.get("/:runId/findings", async (req, res) => {
  res.json(await orchestrator.findings(id(req), findingsSchema.parse(req.query)));
});
analysisRouter.get("/:runId/facts", async (req, res) => {
  res.json(await orchestrator.facts(id(req)));
});
analysisRouter.post("/:runId/cancel", limiter(30, "Too many requests."), async (req, res) => {
  res.json(await orchestrator.cancel(id(req)));
});
analysisRouter.post("/:runId/retry", limiter(6, "Too many retries. Wait a minute."), async (req, res) => {
  res.status(202).json(await orchestrator.retry(id(req)));
});
