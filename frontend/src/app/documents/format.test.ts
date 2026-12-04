import { describe, expect, it } from "vitest";
import { ACCEPT, bytes, countWords, isActive, languageText, methodText, statusTone } from "./format";

describe("document format helpers", () => {
  it("counts French and English words like the backend", () => {
    expect(countWords("Le comité a validé l’ordre du jour — the vote passed.")).toBe(10);
    expect(countWords("   ")).toBe(0);
  });
  it("formats sizes and statuses without inventing states", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(2048)).toBe("2.0 KB");
    expect(bytes(15 * 1024 * 1024)).toBe("15.0 MB");
    expect(statusTone("completed")).toBe("online");
    expect(statusTone("failed")).toBe("danger");
    expect(isActive("ocr")).toBe(true);
    expect(isActive("cancelled")).toBe(false);
    expect(methodText(undefined)).toBe("—");
    expect(languageText(undefined)).toBe("Not determined");
  });
  it("accepts exactly the supported upload formats", () => {
    expect(ACCEPT.split(",")).toEqual([".pdf", ".docx", ".txt", ".md", ".markdown", ".png", ".jpg", ".jpeg", ".webp"]);
  });
});
