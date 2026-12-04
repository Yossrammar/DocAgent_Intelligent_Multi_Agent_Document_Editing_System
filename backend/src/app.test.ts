import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "./app.js";
import { env } from "./config/env.js";
describe("API safety", () => {
  it("returns backend liveness and security headers", async () => {
    const r = await request(app).get("/api/health");
    expect(r.status).toBe(200);
    expect(r.body.freeOnly).toBe(true);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-powered-by"]).toBeUndefined();
  });
  it("does not expose configured secrets", async () => {
    for (const path of [
      "/api/health",
      "/api/ai/providers",
      "/api/ai/usage",
      "/api/research/status",
      "/api/openapi.json",
    ]) {
      const r = await request(app).get(path);
      for (const key of [
        env.GEMINI_API_KEY,
        env.GROQ_API_KEY,
        env.OPENROUTER_API_KEY,
        env.TAVILY_API_KEY,
        env.MONGODB_URI,
      ].filter(Boolean))
        expect(r.text).not.toContain(key);
    }
  });
  it("validates before spending quota", async () => {
    const r = await request(app)
      .post("/api/ai/test")
      .send({ provider: "paid", prompt: "hello" });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION_ERROR");
  });
  it("rejects paid models and advanced search", async () => {
    expect(
      (
        await request(app)
          .post("/api/ai/test")
          .send({ provider: "openrouter", model: "paid" })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post("/api/research/test")
          .send({ query: "test", search_depth: "advanced" })
      ).status,
    ).toBe(400);
  });
  it("blocks foreign browser origins", async () => {
    const r = await request(app)
      .post("/api/ai/test")
      .set("Origin", "https://untrusted.example")
      .send({ provider: "groq" });
    expect(r.status).toBe(403);
  });
  it("returns a safe malformed JSON error", async () => {
    const r = await request(app)
      .post("/api/ai/test")
      .set("Content-Type", "application/json")
      .send("{bad");
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("INVALID_JSON");
  });
});
