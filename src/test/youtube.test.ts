import { describe, expect, it } from "vitest";
import { sanitizeYoutube, shortsMeta, ytDue, YT_RULE } from "@/lib/youtube";

const CID = "UC" + "a".repeat(22);
describe("youtube shorts rules", () => {
  it("sanitizes settings and drops bad channel ids", () => {
    const s = sanitizeYoutube({ enabled: true, privacy: "hacked", channels: { [CID]: { categories: ["gta-vi", 5], per_day: 99, from: "25:00" }, bad: {} } });
    expect(s.privacy).toBe("private"); expect(Object.keys(s.channels)).toEqual([CID]);
    expect(s.channels[CID]).toEqual({ enabled: true, categories: ["gta-vi"], per_day: 10, from: "10:00", to: "23:00" });
  });
  it("paces uploads evenly inside the window", () => {
    const r = { ...YT_RULE, per_day: 3, from: "10:00", to: "22:00" }; // 4 h apart
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(ytDue(r, 9 * 60, 0, null, now)).toBe(false);          // before the window
    expect(ytDue(r, 11 * 60, 0, null, now)).toBe(true);
    expect(ytDue(r, 11 * 60, 1, now - 60 * 60_000, now)).toBe(false); // 1 h after the last one
    expect(ytDue(r, 15 * 60, 1, now - 4 * 3600_000, now)).toBe(true);
    expect(ytDue(r, 15 * 60, 3, null, now)).toBe(false);         // daily count reached
  });
  it("turns a TikTok caption into Shorts metadata", () => {
    const m = shortsMeta("Он не ожидал такого финала 😳\n🎮 avice\n#dota2 #стрим #dota2");
    expect(m.title).toBe("Он не ожидал такого финала 😳"); expect(m.tags).toEqual(["dota2", "стрим"]); expect(m.description.endsWith("#Shorts")).toBe(true);
  });
});
