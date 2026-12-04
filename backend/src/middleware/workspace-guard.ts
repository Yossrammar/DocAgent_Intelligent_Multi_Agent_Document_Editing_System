import type { Request, Response, NextFunction } from "express";
import { mongoose } from "../config/database.js";
import { DocumentModel } from "../models/documents/document.js";
import { AnalysisRunModel } from "../models/analysis/analysis.js";
import { DigitalTwinModel } from "../models/twin/twin.js";
import { workspaceId } from "./anonymous-session.js";

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f\d]{24}$/i.test(id);
export async function workspaceGuard(req: Request, res: Response, next: NextFunction) {
  if (mongoose.connection.readyState !== 1) return next();
  const parts = req.path.split("/").filter(Boolean);
  const checks: Promise<unknown>[] = [];
  const owned = (model: typeof DocumentModel | typeof AnalysisRunModel | typeof DigitalTwinModel, id: unknown) => {
    if (!validId(id)) return Promise.resolve(false);
    return model.exists({ _id: id, workspaceId: workspaceId() });
  };
  if (parts[0] === "documents" && parts[1] && !["upload", "text"].includes(parts[1])) checks.push(owned(DocumentModel, parts[1]));
  if (parts[0] === "analyses" && parts[1] && parts[1] !== "agents") checks.push(owned(AnalysisRunModel, parts[1]));
  if (parts[0] === "twins" && parts[1]) checks.push(owned(DigitalTwinModel, parts[1]));
  for (const [key, model] of [["documentId", DocumentModel], ["analysisId", AnalysisRunModel], ["runId", AnalysisRunModel]] as const) {
    const value = req.body?.[key];
    if (value !== undefined) checks.push(owned(model, value));
  }
  if (parts[0] === "analyses" && req.query.documentId !== undefined) checks.push(owned(DocumentModel, req.query.documentId));
  try {
    if ((await Promise.all(checks)).some((found) => !found)) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Resource not found." } });
      return;
    }
    next();
  } catch (error) { next(error); }
}
