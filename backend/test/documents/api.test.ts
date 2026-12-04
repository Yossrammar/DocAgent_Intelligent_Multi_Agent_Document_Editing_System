import request from "supertest";
import { describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import { env } from "../../src/config/env.js";

// Database is not connected in unit tests: these cover the HTTP guards that run
// before persistence. Persistence is verified live by scripts/verify-documents.mjs.
describe("document API guards", () => {
  it("validates direct text before touching the database", async () => {
    const empty = await request(app).post("/api/documents/text").send({ title: "T", content: "   " });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe("VALIDATION_ERROR");
    const noTitle = await request(app).post("/api/documents/text").send({ title: "", content: "x" });
    expect(noTitle.status).toBe(400);
  });
  it("accepts large text bodies only on text routes and reports database unavailability honestly", async () => {
    const big = await request(app).post("/api/documents/text").send({ title: "Big", content: "mot ".repeat(5000) });
    expect(big.status).toBe(503);
    expect(big.body.error.code).toBe("DATABASE_UNAVAILABLE");
    const tooBigElsewhere = await request(app).post("/api/ai/test").send({ provider: "groq", prompt: "x".repeat(20000) });
    expect(tooBigElsewhere.status).toBe(413);
  });
  it("rejects uploads without a file, with several files or above the size limit", async () => {
    expect((await request(app).post("/api/documents/upload").field("title", "x")).status).toBe(400);
    const two = await request(app).post("/api/documents/upload").attach("file", Buffer.from("a"), "a.txt").attach("file", Buffer.from("b"), "b.txt");
    expect(two.status).toBe(400);
    const big = await request(app).post("/api/documents/upload").attach("file", Buffer.alloc(env.DOC_MAX_FILE_MB * 1024 * 1024 + 10, 65), "big.txt");
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe("FILE_TOO_LARGE");
  });
  it("denies cross-origin state changes", async () => {
    const r = await request(app).delete("/api/documents/000000000000000000000000").set("Origin", "https://evil.example");
    expect(r.status).toBe(403);
  });
  it("rejects unknown query parameters and publishes the endpoints in OpenAPI", async () => {
    expect((await request(app).get("/api/documents?evil=1")).status).toBe(400);
    const spec = await request(app).get("/api/openapi.json");
    expect(Object.keys(spec.body.paths)).toEqual(expect.arrayContaining(["/documents/upload", "/documents/text", "/documents/{id}/blocks", "/documents/{id}/content", "/documents/{id}/original"]));
  });
});
