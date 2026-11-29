import { describe, expect, it } from "vitest";
import { isFragment } from "@/lib/clip-length";

describe("fragment guard", () => {
  it("rejects 2-7 s cuts of speech and chat windows", () => {
    expect(isFragment(1.8, "speech", 9.9)).toBe(true);
    expect(isFragment(7.1, "chat", 55)).toBe(true);
  });
  it("rejects a chat clip far shorter than its 90 s cut", () => expect(isFragment(20, "chat", 55)).toBe(true));
  it("keeps normal clips", () => {
    expect(isFragment(26, "speech", 21)).toBe(false);
    expect(isFragment(90, "chat", 55)).toBe(false);
    expect(isFragment(36, "chat", 55)).toBe(false);
  });
  it("never rejects on unknown duration", () => expect(isFragment(null, "chat", 55)).toBe(false));
});
