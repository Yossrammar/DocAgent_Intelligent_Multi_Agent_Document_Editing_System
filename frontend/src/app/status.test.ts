import { describe, it, expect } from "vitest";
import { statusLabel } from "./status";
describe("honest service labels", () => {
  it("never displays an untested or failed provider as online", () => {
    for (const state of [
      "configured_not_tested",
      "not_configured",
      "rate_limited",
      "quota_exceeded",
      "authentication_failed",
      "service_unavailable",
      "loading",
      "unexpected",
    ])
      expect(statusLabel(state)).not.toBe("Online");
    expect(statusLabel("online")).toBe("Online");
  });
});
