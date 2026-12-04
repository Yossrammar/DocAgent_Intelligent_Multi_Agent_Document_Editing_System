import { createServer } from "node:http";
import { Server } from "socket.io";
import { app } from "./app.js";
import { env, origins } from "./config/env.js";
import { connectDatabase, mongoose } from "./config/database.js";
import { manager, research, ledger } from "./services/container.js";
import { logger } from "./utils/logger.js";
import { setEmitter } from "./services/realtime.js";
import { documents } from "./services/documents/document-service.js";
import { orchestrator } from "./orchestrator/orchestrator.js";
import { twins } from "./twin/twin-service.js";
import { sessionWorkspace, workspaceId } from "./middleware/anonymous-session.js";
import { DocumentModel } from "./models/documents/document.js";
import { AnalysisRunModel } from "./models/analysis/analysis.js";
import { DigitalTwinModel } from "./models/twin/twin.js";
const server = createServer(app);
const io = new Server(server, {
  cors: { origin: origins, credentials: true },
  maxHttpBufferSize: 8192,
  allowRequest: (req, cb) =>
    cb(null, !req.headers.origin || origins.includes(req.headers.origin)),
});
io.use((socket, next) => {
  const workspace = sessionWorkspace(socket.handshake.auth?.token);
  if (!workspace && env.SESSION_SECRET) return next(new Error("SESSION_REQUIRED"));
  socket.join(workspace ?? "local");
  next();
});
setEmitter((event, payload) => {
  const data = payload as { id?: string; documentId?: string; runId?: string; twinId?: string };
  void (async () => {
    let documentId = data.documentId ?? data.id;
    if (!documentId && data.runId) documentId = String((await AnalysisRunModel.findById(data.runId).select("documentId").lean())?.documentId ?? "");
    if (!documentId && data.twinId) documentId = String((await DigitalTwinModel.findById(data.twinId).select("documentId").lean())?.documentId ?? "");
    if (!documentId || !mongoose.isValidObjectId(documentId)) return;
    const doc = await DocumentModel.findById(documentId).select("workspaceId").lean();
    if (doc) io.to(doc.workspaceId).emit(event, payload);
    else if (event === "document:deleted") io.to(workspaceId()).emit(event, payload);
  })().catch(() => logger.warn({ event: "realtime_delivery_failed" }));
});
io.on("connection", (socket) =>
  socket.emit("services:update", {
    providers: manager.status(),
    research: research.status(),
  }),
);
const broadcast = setInterval(
  () =>
    io.emit("services:update", {
      providers: manager.status(),
      research: research.status(),
    }),
  15000,
);
broadcast.unref();
await connectDatabase();
if (mongoose.connection.readyState === 1)
  await ledger.loadPersistent().catch((error: Error) =>
    logger.warn({ event: "usage_ledger_initialization_failed", category: error.name }),
  );
server.listen(env.PORT, env.HOST, () =>
  logger.info({
    event: "server_started",
    url: `http://${env.HOST}:${env.PORT}`,
  }),
);
server.on("error", (error) => {
  logger.error({
    event: "server_error",
    category: (error as NodeJS.ErrnoException).code,
  });
  process.exitCode = 1;
});
mongoose.connection.on("connected", () => {
  void ledger.loadPersistent().catch((error: Error) =>
    logger.warn({ event: "usage_ledger_initialization_failed", category: error.name }),
  );
  documents.recoverInterrupted().catch(() =>
    logger.warn({ event: "document_recovery_failed" }),
  );
  orchestrator.recoverInterrupted().catch(() =>
    logger.warn({ event: "analysis_recovery_failed" }),
  );
  twins.recoverInterrupted().catch(() => logger.warn({ event: "twin_recovery_failed" }));
});
const reconnect = setInterval(() => {
  if (mongoose.connection.readyState === 0) void connectDatabase();
}, 30000);
reconnect.unref();
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(broadcast);
  clearInterval(reconnect);
  const force = setTimeout(() => process.exit(1), 10000);
  force.unref();
  orchestrator.shutdown();
  await documents.shutdown();
  await ledger.flush();
  await new Promise<void>((resolve) => io.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeIdleConnections();
  await mongoose.disconnect();
  logger.info({ event: "shutdown_complete" });
  clearTimeout(force);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
