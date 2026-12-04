import { describe, expect, it, vi } from "vitest";
import request from "supertest";

describe("anonymous demo sessions", () => {
  it("creates separate signed workspaces and rejects a changed token", async () => {
    vi.stubEnv("SESSION_SECRET", "a-local-test-secret-with-at-least-32-characters");
    const { app } = await import("../app.js");
    const { sessionWorkspace } = await import("./anonymous-session.js");
    const first = await request(app).get("/api/session");
    const second = await request(app).get("/api/session");
    expect(first.status).toBe(200);
    expect(first.headers["set-cookie"]?.[0]).toContain("HttpOnly");
    expect(first.headers["cache-control"]).toBe("private, no-store");
    expect(first.body.token).not.toBe(second.body.token);
    expect(sessionWorkspace(first.body.token)).not.toBe(sessionWorkspace(second.body.token));
    expect(sessionWorkspace(`${first.body.token}x`)).toBeNull();
    const repeated = await request(app).get("/api/session").set("Cookie", first.headers["set-cookie"][0].split(";")[0]);
    expect(repeated.body.token).toBe(first.body.token);
    vi.unstubAllEnvs();
  });
});
