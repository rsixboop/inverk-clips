import { describe, expect, it } from "vitest";
import { clampTrim, shiftWords, peakOffset } from "@/lib/pack-trim";

const W = (a: [number, number][]) => a.map(([start, end]) => ({ word: "x", start, end }));

describe("smart trim", () => {
  it("never starts later than 3 s before the peak", () => expect(clampTrim({ proposed: { start: 45 }, peak: 40, duration: 90, words: [] }).start).toBe(37));
  it("does not cut a word in half and keeps the AI end after the peak", () => {
    const t = clampTrim({ proposed: { start: 22, end: 60 }, peak: 40, duration: 90, words: W([[5, 6], [21.5, 23], [30, 31], [58, 61], [70, 71]]) });
    expect(t.start).toBe(21.3); expect(t.end).toBe(61.2);
  });
  it("skips dead air before the first word, ignores tiny trims", () => {
    expect(clampTrim({ proposed: null, peak: null, duration: 25, words: W([[4, 5], [10, 12]]) }).start).toBe(3.4);
    expect(clampTrim({ proposed: { start: 1 }, peak: 20, duration: 30, words: W([[0.5, 2]]) }).start).toBe(0);
  });
  it("keeps at least 12 s", () => { const t = clampTrim({ proposed: { start: 5, end: 8 }, peak: null, duration: 60, words: [] }); expect((t.end ?? 60) - t.start).toBeGreaterThanOrEqual(12); });
  it("re-times captions", () => expect(shiftWords(W([[1, 2], [10, 11]]), { start: 9.5, end: null })).toEqual([{ word: "x", start: 0.5, end: 1.5 }]));
  it("peak offset from recorder padding", () => expect(peakOffset({ trigger: "chat", start_at: "2026-01-01T00:00:00Z", peak_at: "2026-01-01T00:00:10Z" })).toBe(30));
});
