import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { databaseStatus } from "../config/database.js";
import { manager, ledger, research } from "../services/container.js";
import { testAI, testResearch } from "../controllers/infrastructure.js";
export const api = Router();
api.get("/health", (_req, res) =>
  res.json({
    state: "online",
    service: "DocPulse AI",
    phase: 4,
    freeOnly: true,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  }),
);
api.get("/health/database", async (_req, res) => {
  const status = await databaseStatus();
  res.status(status.state === "online" ? 200 : 503).json(status);
});
api.get("/ai/providers", (_req, res) =>
  res.json({ providers: manager.status(), freeOnly: true }),
);
api.get("/ai/usage", (_req, res) => res.json(ledger.summary()));
api.get("/research/status", (_req, res) => res.json(research.status()));
const tests = rateLimit({
  windowMs: 60000,
  limit: 6,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: {
      code: "TEST_RATE_LIMIT",
      message: "Connection-test limit reached. Wait a minute.",
      state: "rate_limited",
    },
  },
});
api.post("/ai/test", tests, testAI);
api.post("/research/test", tests, testResearch);
