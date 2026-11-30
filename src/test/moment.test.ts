import { describe, expect, it } from "vitest";
import { chatSample, inStreamWarmup, normalizeMoment, rating01 } from "@/lib/moment";
import { normalizeSpeechJudge } from "@/lib/speech-judge";

describe("moment quality bar", () => {
  it("reads 1-10 and legacy 0..1 scores", () => { expect(rating01(8)).toBe(0.8); expect(rating01(0.7)).toBe(0.7); expect(rating01("x")).toBe(0); expect(rating01(15)).toBe(1); expect(rating01(1)).toBe(0.1); });
  it("speech needs 8/10", () => {
    const lines = [{ t: 0 }, { t: 30 }];
    expect(normalizeSpeechJudge({ keep: true, score: 7, start: 0, end: 20 }, lines).keep).toBe(false);
    expect(normalizeSpeechJudge({ keep: true, score: 8, start: 0, end: 20 }, lines).keep).toBe(true);
  });
  it("chat moment keeps 7+ and returns one scene per frame", () => {
    const v = normalizeMoment({ rating: 7, reason: "  смешно ", frames: [{ activity: "gameplay", confidence: 0.9, game: "Dota 2" }, { activity: "dance" }] }, 3);
    expect(v.keep).toBe(true); expect(v.rating).toBe(7); expect(v.reason).toBe("смешно");
    expect(v.scenes.map((s) => s.activity)).toEqual(["gameplay", "unknown", "unknown"]);
    expect(normalizeMoment({ rating: 6.5 }, 1).keep).toBe(false);
  });
  it("samples distinct chat lines around the peak", () => {
    const ev = [{ ts: 0, text: "раньше" }, { ts: 10_000, text: "КЕК" }, { ts: 11_000, text: "кек" }, { ts: 15_000, text: "ахахах" }, { ts: 60_000, text: "позже" }];
    expect(chatSample(ev, 10_000)).toBe("чат: КЕК | ахахах");
    expect(chatSample([], 0)).toBe("");
  });
  it("ignores the stream-start greeting flood", () => {
    const st = "2026-11-30T11:49:24Z", t = Date.parse(st);
    expect(inStreamWarmup(t + 16_000, st)).toBe(true); expect(inStreamWarmup(t + 4 * 60_000, st)).toBe(false); expect(inStreamWarmup(t, null)).toBe(false);
  });
});
