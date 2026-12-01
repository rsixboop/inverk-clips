import { describe, expect, it } from "vitest";
import { buildAnalytics, dropReason, type Raw } from "@/lib/analytics";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const raw: Raw = {
  monitors: [{ id: "m1", name: "avice", archived: false, mode: "recorder", live: true, recorder: { capture_state: "buffering", buffer_s: 600, version: "2.8" } }],
  highlights: [
    { monitor_id: "m1", trigger: "speech", status: "done", detail: null, created_at: ago(5), job_id: "c1" },
    { monitor_id: "m1", trigger: "chat", status: "unavailable", detail: "Нет записи до этого момента: …", created_at: ago(4), job_id: null },
    { monitor_id: "m1", trigger: "chat", status: "unavailable", detail: "пропущено — слабый момент (ИИ 4/10): …", created_at: ago(3), job_id: null },
  ],
  clips: [{ id: "c1", created_at: ago(5), packaged_from: null, category: "Dota 2" }, { id: "p1", created_at: ago(4), packaged_from: "c1", category: "Dota 2" }],
  packs: [{ src: "c1", state: "done", out_job: "p1" }],
  ledger: [{ job_id: "p1", src: "c1", account: "acc", state: "submitted", at: ago(4), cmd_id: "cmd1" }],
  safety: {}, ratings: { c1: 1 }, postOfCmd: { cmd1: "post1" },
  posts: [{ id: "post1", channel: "acc", status: "sent", sent_at: ago(2), due_at: ago(2), text: "Хук\n#tag", link: null, views: 600, avg_watch: 11, likes: 9, comments: 2, shares: 1 }],
  channels: [{ id: "acc", name: "dota_clipper1", service: "tiktok" }],
  ai: { cap: 3, days: [{ day: "2026-11-30", usd: 0.8, calls: 10, by_task: { dialogue: { calls: 10, usd: 0.8 } } }] },
};

describe("pipeline analytics", () => {
  it("classifies why a moment was dropped", () => {
    expect(dropReason({ status: "unavailable", detail: "Не нарезано: «IRL» не входит в ваши категории" })).toBe("off_category");
    expect(dropReason({ status: "unavailable", detail: "Обрывок: 3 с" })).toBe("rec_loss");
    expect(dropReason({ status: "timestamp_only", detail: null })).toBe("timestamp_only");
    expect(dropReason({ status: "done", detail: null })).toBeNull();
  });
  it("follows a moment from detection to TikTok views", () => {
    const a = buildAnalytics(raw, 1, NOW, 60);
    expect(a.funnel.map((f) => f.value)).toEqual([3, 3, 1, 1, 1, 1]);
    expect(a.drops.map((d) => [d.key, d.value])).toEqual([["ai_rejected", 1], ["rec_loss", 1]]);
    expect(a.kpi).toMatchObject({ moments: 3, clips: 1, posted: 1, views: 600, likes: 1, aiUsd: 0.8 });
    expect(a.topPosts[0]).toMatchObject({ streamer: "avice", category: "Dota 2", trigger: "speech", text: "Хук", account: "dota_clipper1" });
    expect(a.streamers[0]).toMatchObject({ name: "avice", moments: 3, clips: 1, posted: 1, views: 600, lost: 1, aiRejected: 1 });
    expect(a.series).toHaveLength(24);
    expect(a.series.reduce((s, b) => s + b.moments, 0)).toBe(3);
  });
});

describe("reach", () => {
  it("sums views and likes per TikTok account and YouTube channel", () => {
    const a = buildAnalytics({ ...raw, ytChannels: [{ id: "UCx", name: "Dota 2 Clipper", subscribers: 12 }],
      ytVideos: [{ id: "v1", channel: "UCx", views: 240, likes: 9, comments: 1, published_at: null, privacy: "public" }] }, 7, NOW, 60);
    expect(a.reach.totals).toMatchObject({ views: 840, likes: 18, tiktokViews: 600, youtubeViews: 240, posts: 2 });
    expect(a.reach.channels.map((c) => [c.platform, c.name, c.views])).toEqual([["tiktok", "dota_clipper1", 600], ["youtube", "Dota 2 Clipper", 240]]);
  });
});
