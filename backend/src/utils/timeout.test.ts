import { describe, it, expect } from "vitest";
import { withAbort } from "./timeout.js";
describe("SDK deadline enforcement", () => {
  it("rejects promptly even when an SDK ignores cancellation", async () => {
    const controller = new AbortController();
    const operation = withAbort(new Promise(() => {}), controller.signal);
    controller.abort(new DOMException("Deadline reached", "TimeoutError"));
    await expect(operation).rejects.toMatchObject({ name: "TimeoutError" });
  });
  it("returns successful values before the deadline", async () => {
    expect(
      await withAbort(Promise.resolve("ok"), new AbortController().signal),
    ).toBe("ok");
  });
});
