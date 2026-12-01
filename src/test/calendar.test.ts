import { describe, expect, it } from "vitest";
import { buildCalendar } from "@/lib/calendar";

const NOW = Date.parse("2026-12-01T12:00:00Z"); const FROM = Date.parse("2026-11-30T00:00:00Z"); const TO = FROM + 7 * 86_400_000;
const CID = "UC" + "a".repeat(22);
const base = { tiktokNames: { c1: "dota_clipper1" }, ytNames: { [CID]: "Dota 2 Clipper" }, from: FROM, to: TO, now: NOW, tzOffsetMin: 60 };
const post = (id: string, status: string, at: string, gone = false) => ({ id, channel: "c1", status, due_at: at, sent_at: status === "sent" ? at : null, text: `Хук ${id}\n#tag`, link: null, views: 5, gone, error: null });

describe("posting calendar", () => {
  it("shows queued, published and deleted TikTok posts in range", () => {
    const items = buildCalendar({ ...base, posts: [post("a", "scheduled", "2026-12-02T08:00:00Z"), post("b", "sent", "2026-11-30T09:00:00Z", true), post("c", "sent", "2026-11-20T09:00:00Z")], uploads: [], ytRules: {}, ytEnabled: false });
    expect(items.map((i) => [i.id, i.status, i.title])).toEqual([["tt:b", "gone", "Хук b"], ["tt:a", "scheduled", "Хук a"]]);
  });
  it("plans the remaining YouTube uploads, never in the past", () => {
    const items = buildCalendar({ ...base, posts: [], ytEnabled: true, ytRules: { [CID]: { enabled: true, categories: ["dota-2"], per_day: 3, from: "08:00", to: "23:00" } },
      uploads: [{ id: "j1", channel: CID, at: "2026-12-01T07:05:00Z", title: "Ролик", url: "https://youtube.com/shorts/x", privacy: "private", views: 3, state: "uploaded" }] });
    const today = items.filter((i) => i.at.startsWith("2026-12-01"));
    expect(today.map((i) => i.status)).toEqual(["private", "planned"]); // 07:05 done; 13:00 local → 12:00Z past; 18:00 local → 17:00Z
    expect(today[1]!.at).toBe("2026-12-01T17:00:00.000Z");
    expect(items.filter((i) => i.status === "planned").length).toBe(1 + 3 * 5); // today 18:00 local, then 2–6 Dec
  });
});
