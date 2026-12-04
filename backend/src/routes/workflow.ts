// Final MVP workflow: review/approval, assistant, exports (under /api/documents) and X-Ray/Domino (under /api/twins).
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { ASSISTANT_MODES, assistant } from "../assistant/assistant-service.js";
import { exportsService } from "../export/export-service.js";
import { review } from "../review/review-service.js";
import { twins } from "../twin/twin-service.js";
import { AppError } from "../utils/errors.js";

const limiter = (limit: number, message: string) =>
  rateLimit({ windowMs: 60000, limit, standardHeaders: "draft-8", legacyHeaders: false, message: { error: { code: "RATE_LIMITED", message, state: "rate_limited" } } });
const writeLimit = limiter(60, "Too many review actions. Wait a minute.");
const chatLimit = limiter(12, "Too many assistant messages. Wait a minute.");
const exportLimit = limiter(20, "Too many exports. Wait a minute.");
const p = (req: { params: Record<string, unknown> }, key: string) => String(req.params[key]);
const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const text = (max: number) => z.string().max(max);
const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

const proposalSchema = z
  .object({
    blockId: z.string().min(1).max(80),
    kind: z.enum(["replace", "insert"]),
    original: text(2000).optional(),
    proposed: text(4000).refine((v) => v.trim().length > 0, "The proposed text is empty."),
    source: z.enum(["finding", "assistant", "simulation", "manual"]),
    runId: objectId.optional(),
    fid: z.string().max(40).optional(),
    reason: text(300).optional(),
  })
  .strict()
  .refine((v) => v.kind === "insert" || !!v.original?.trim(), { message: "A replacement needs the original passage.", path: ["original"] });
const applySchema = z.object({ ids: z.array(objectId).min(1).max(30), baseVersion: z.number().int().min(1) }).strict();
const chatSchema = z
  .object({
    message: text(1500).refine((v) => v.trim().length > 0, "Write a message."),
    mode: z.enum(ASSISTANT_MODES).default("ask"),
    blockIds: z.array(z.string().max(80)).max(8).optional(),
    history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: text(800) }).strict()).max(6).optional(),
    consent: z.boolean().optional(),
  })
  .strict();

/** Mounted under /api/documents. */
export const workflowRouter = Router();
workflowRouter.get("/:id/review", async (req, res) => {
  res.json(await review.overview(p(req, "id")));
});
workflowRouter.post("/:id/proposals", writeLimit, async (req, res) => {
  res.status(201).json({ proposal: await review.create(p(req, "id"), proposalSchema.parse(req.body ?? {})) });
});
workflowRouter.post("/:id/proposals/apply", writeLimit, async (req, res) => {
  const body = applySchema.parse(req.body ?? {});
  res.json(await review.apply(p(req, "id"), body.ids, body.baseVersion));
});
workflowRouter.post("/:id/proposals/:proposalId/reject", writeLimit, async (req, res) => {
  const body = z.object({ note: text(300).optional() }).strict().parse(req.body ?? {});
  res.json({ proposal: await review.reject(p(req, "id"), p(req, "proposalId"), body.note) });
});
workflowRouter.post("/:id/findings/:runId/:fid/decision", writeLimit, async (req, res) => {
  const body = z.object({ decision: z.enum(["rejected", "resolved"]), note: text(300).optional() }).strict().parse(req.body ?? {});
  res.json(await review.decide(p(req, "id"), p(req, "runId"), z.string().max(40).parse(req.params.fid), body.decision, body.note));
});
workflowRouter.get("/:id/revisions", async (req, res) => {
  res.json(await review.revisions(p(req, "id")));
});
workflowRouter.post("/:id/assistant", chatLimit, async (req, res) => {
  const body = chatSchema.parse(req.body ?? {});
  // Document excerpts leave the server only after explicit confirmation.
  if (body.consent !== true) throw new AppError("CONSENT_REQUIRED", "Confirm that document excerpts may be sent to a free AI provider.", 400);
  const { consent: _c, ...input } = body;
  res.json(await assistant.chat(p(req, "id"), input));
});
workflowRouter.get("/:id/summaries", async (req, res) => {
  res.json(await assistant.summaries(p(req, "id")));
});
workflowRouter.get("/:id/passport", async (req, res) => {
  res.json(await exportsService.passport(p(req, "id")));
});
workflowRouter.get("/:id/export.json", exportLimit, async (req, res) => {
  const q = z.object({ summary: bool.default(true), download: bool.default(true) }).strict().parse(req.query);
  const data = await exportsService.json(p(req, "id"), { summary: q.summary });
  if (q.download) res.setHeader("Content-Disposition", `attachment; filename="document_v${data.document.version}.json"`);
  res.json(data);
});
workflowRouter.get("/:id/export.pdf", exportLimit, async (req, res) => {
  const q = z.object({ summary: bool.default(false), passport: bool.default(true) }).strict().parse(req.query);
  const { buffer, filename } = await exportsService.pdf(p(req, "id"), q);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(buffer);
});

/** Mounted under /api/twins. */
export const xrayRouter = Router();
xrayRouter.get("/:id/graph", async (req, res) => {
  res.json(await twins.graph(p(req, "id")));
});
xrayRouter.post("/:id/simulate", limiter(60, "Too many simulations. Wait a minute."), async (req, res) => {
  const body = z.object({ nodeId: z.string().min(1).max(40), value: z.number().finite(), propose: z.boolean().default(false) }).strict().parse(req.body ?? {});
  const result = await twins.simulate(p(req, "id"), body.nodeId, body.value);
  // Proposals go through the human validation workflow; nothing is applied here.
  const proposals = [];
  const rejected: string[] = [];
  if (body.propose) {
    if (!result.passages.length) throw new AppError("NOTHING_TO_PROPOSE", "No document passage can be rewritten from this simulation.", 422);
    for (const ps of result.passages) {
      try {
        proposals.push(
          await review.create(result.documentId, {
            blockId: ps.blockId,
            kind: "replace",
            original: ps.original,
            proposed: ps.proposed,
            source: "simulation",
            reason: `Simulation: ${result.input.label} ${result.input.before} → ${result.input.after}`,
          }),
        );
      } catch (e) {
        rejected.push((e as Error).message);
      }
    }
  }
  res.json({ ...result, proposals, rejected });
});
