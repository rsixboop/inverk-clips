import { describe, expect, it } from "vitest";
import { coverFresh, nearestFrame, parseCover, thumbnailOffsetMs, tileForTime, tileStyle, tileTime } from "@/lib/poster";

describe("clip covers", () => {
  it("maps tiles and times on the 48-tile sheet", () => {
    expect(tileTime(24, 48)).toBe(24); expect(tileForTime(24, 48)).toBe(24); expect(tileForTime(999, 48)).toBe(47); expect(tileForTime(5, 0)).toBe(19);
  });
  it("keeps the TikTok cover inside the video", () => { expect(thumbnailOffsetMs(0, 30)).toBe(500); expect(thumbnailOffsetMs(47, 1)).toBeNull(); expect(thumbnailOffsetMs(12, 48)).toBe(12000); });
  it("sprite position of the last tile is the bottom-right corner", () => expect(tileStyle(47)).toEqual({ backgroundSize: "600% 800%", backgroundPosition: "100% 100%" }));
  it("parses the model's 1-based cover", () => { expect(parseCover(1)).toBe(0); expect(parseCover("48")).toBe(47); expect(parseCover(0)).toBeNull(); expect(parseCover(2.5)).toBeNull(); });
  it("picks the analysis frame nearest the peak", () => expect(nearestFrame([{ second: 2 }, { second: 10 }, { second: 30 }], 12)).toEqual({ second: 10 }));
  it("a re-render invalidates the cover", () => {
    const v = { verdict: "ok" as const, reason: "", source: "sheet" as const, at: "2026-11-30T10:00:00Z", cover: 5 };
    expect(coverFresh(v, "2026-11-30T09:00:00Z")).toBe(true); expect(coverFresh(v, "2026-11-30T11:00:00Z")).toBe(false); expect(coverFresh({ ...v, cover: null }, null)).toBe(false);
  });
});
