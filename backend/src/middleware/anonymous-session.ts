import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.js";

const cookieName = "docpulse_session";
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const context = new AsyncLocalStorage<{ workspaceId: string }>();
if (process.env.RENDER && env.SESSION_SECRET.length < 32)
  throw new Error("SESSION_SECRET must contain at least 32 characters on Render.");

function mac(value: string) {
  return createHmac("sha256", env.SESSION_SECRET).update(value).digest("hex");
}
export function workspaceId() { return context.getStore()?.workspaceId ?? "local"; }
export function sessionWorkspace(token: unknown): string | null {
  if (!env.SESSION_SECRET || typeof token !== "string") return null;
  const [id, expires, signature] = token.split(".");
  if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id) || !expires || !/^\d+$/.test(expires) || !signature || Number(expires) <= Date.now()) return null;
  const expected = Buffer.from(mac(`${id}.${expires}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return `anon:${mac(id).slice(0, 32)}`;
}
function cookieToken(req: Request) {
  return req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
}
export function anonymousSession(req: Request, res: Response, next: NextFunction) {
  if (req.path === "/health") return next();
  res.setHeader("Cache-Control", "private, no-store");
  if (!env.SESSION_SECRET) return context.run({ workspaceId: "local" }, next);
  let token = cookieToken(req);
  let workspace = sessionWorkspace(token);
  if (!workspace) {
    const id = randomBytes(32).toString("base64url");
    const expires = String(Date.now() + lifetimeMs);
    token = `${id}.${expires}.${mac(`${id}.${expires}`)}`;
    workspace = sessionWorkspace(token)!;
    res.cookie(cookieName, token, { httpOnly: true, secure: !!process.env.RENDER, sameSite: "lax", maxAge: lifetimeMs, path: "/" });
  }
  res.locals.sessionToken = token;
  context.run({ workspaceId: workspace }, next);
}
export function sessionStatus(_req: Request, res: Response) {
  res.json({ anonymous: true, token: res.locals.sessionToken ?? null });
}
