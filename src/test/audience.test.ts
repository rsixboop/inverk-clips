import { describe, expect, it } from "vitest";
import { streamerFactor, audienceTaste, MIN_POSTS, type Audience } from "@/server/audience.server";

const posts = Array.from({ length: 10 }, (_, i) => ({ src: `s${i}`, monitor_id: i < 4 ? "A" : "B", account: "x", views: i < 4 ? 1000 : 100, avg_watch_s: 10, due_at: "", reason: `речь: момент ${i}` }));
const a: Audience = { posts, median: 100, byMonitor: { A: { n: 4, median: 1000 }, B: { n: 6, median: 100 } } };

describe("audience feedback", () => {
  it("boosts streamers viewers watch more, within 0.85–1.25", () => { expect(streamerFactor(a, "A")).toBe(1.25); expect(streamerFactor(a, "B")).toBe(1); });
  it("stays neutral until enough posts have settled", () => {
    expect(streamerFactor({ ...a, posts: posts.slice(0, MIN_POSTS - 1) }, "A")).toBe(1);
    expect(audienceTaste({ ...a, posts: posts.slice(0, MIN_POSTS - 1) })).toBe("");
  });
  it("shows the judge the most and least watched moments", () => { const t = audienceTaste(a); expect(t).toContain("Most watched"); expect(t).toContain("(1000 просм.)"); });
});
