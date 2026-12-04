import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import swagger from "swagger-ui-express";
import { env, origins } from "./config/env.js";
import { openapi } from "./config/openapi.js";
import { api } from "./routes/api.js";
import { documentsRouter } from "./routes/documents.js";
import { analysisRouter } from "./routes/analysis.js";
import { documentTwinRouter, twinRouter } from "./routes/twins.js";
import { workflowRouter, xrayRouter } from "./routes/workflow.js";
import { errorHandler } from "./middleware/errors.js";
import { logger, redact } from "./utils/logger.js";
import { anonymousSession, sessionStatus } from "./middleware/anonymous-session.js";
import { workspaceGuard } from "./middleware/workspace-guard.js";
export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: origins, credentials: true }));
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () =>
    logger.info({
      event: "request",
      method: req.method,
      path: redact(req.path),
      status: res.statusCode,
      durationMs: Date.now() - start,
    }),
  );
  next();
});
app.use(
  "/api",
  rateLimit({
    windowMs: 60000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      error: {
        code: "RATE_LIMITED",
        message: "Too many API requests.",
        state: "rate_limited",
      },
    },
  }),
);
// Only text-document routes accept large JSON bodies; everything else keeps 8 kB.
app.use(
  ["/api/documents/text", /^\/api\/documents\/[^/]+\/content$/],
  express.json({ limit: Math.ceil(env.DOC_MAX_TEXT_CHARS * 4.2) + 4096 }),
);
app.use(express.json({ limit: "8kb" }));
app.use((req, res, next) => {
  if (
    ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
    req.headers.origin &&
    !origins.includes(req.headers.origin)
  ) {
    res
      .status(403)
      .json({
        error: { code: "ORIGIN_DENIED", message: "Origin not allowed." },
      });
    return;
  }
  next();
});
app.use("/api", anonymousSession);
app.get("/api/session", sessionStatus);
app.use("/api", workspaceGuard);
// Final redaction also covers a model unexpectedly echoing a secret.
app.use((_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => json(JSON.parse(redact(JSON.stringify(body))));
  next();
});
app.get("/api/openapi.json", (_req, res) => res.json(openapi));
app.use("/api/docs", swagger.serve, swagger.setup(openapi));
app.use("/api/documents", documentTwinRouter);
app.use("/api/documents", workflowRouter);
app.use("/api/documents", documentsRouter);
app.use("/api/analyses", analysisRouter);
app.use("/api/twins", xrayRouter);
app.use("/api/twins", twinRouter);
app.use("/api", api);
app.use((_req, res) =>
  res
    .status(404)
    .json({ error: { code: "NOT_FOUND", message: "Endpoint not found." } }),
);
app.use(errorHandler);
