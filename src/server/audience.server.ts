// Audience feedback: what TikTok viewers actually watched. Joins autopost ledger → Buffer command (post id) →
// Buffer mirror metrics (views, average watch time). Used only once there is enough data, and only softly:
// a per-streamer rank factor (0.85–1.25) and best/worst examples for the speech judge.
type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];

export type PostStat = { src: string; monitor_id: string | null; account: string; views: number; avg_watch_s: number; due_at: string; reason: string | null };
export type Audience = { posts: PostStat[]; median: number; byMonitor: Record<string, { n: number; median: number }> };

/** Minimum published posts (settled ≥ 24 h) before audience signals are used at all. */
export const MIN_POSTS = 8, MIN_PER_STREAMER = 3, SETTLE_MS = 24 * 3600_000;

const median = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

/** Pure: streamer rank factor from audience medians; 1 when data is too thin. */
export function streamerFactor(a: Audience | null, monitorId: string | null | undefined): number {
  if (!a || !monitorId || a.posts.length < MIN_POSTS || a.median <= 0) return 1;
  const m = a.byMonitor[monitorId];
  if (!m || m.n < MIN_PER_STREAMER) return 1;
  return Math.min(1.25, Math.max(0.85, Math.sqrt(m.median / a.median)));
}

/** Pure: judge prompt block with the moments viewers watched most / least. Empty when data is thin. */
export function audienceTaste(a: Audience | null): string {
  if (!a || a.posts.length < MIN_POSTS) return "";
  const withReason = a.posts.filter((p) => p.reason);
  const top = [...withReason].sort((x, y) => y.views - x.views).slice(0, 3), low = [...withReason].sort((x, y) => x.views - y.views).slice(0, 3);
  if (!top.length) return "";
  const fmt = (p: PostStat) => `- ${String(p.reason).replace(/^(речь|чат|событие):\s*/i, "").replace(/\s+/g, " ").slice(0, 130)} (${p.views} просм.)`;
  return ["", "TikTok viewers' reaction to clips already published (real views). Prefer moments like the most watched, avoid ones like the least watched:",
    `Most watched:\n${top.map(fmt).join("\n")}`, `Least watched:\n${low.map(fmt).join("\n")}`].join("\n");
}

let cache: { uid: string; at: number; value: Audience } | null = null;
export async function audience(db: Db, uid: string): Promise<Audience> {
  if (cache && cache.uid === uid && Date.now() - cache.at < 30 * 60_000) return cache.value;
  const { data: ledger } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "autopost:%").limit(5000);
  const rows = (ledger ?? []).map((r) => r.settings as { src_job?: string; account?: string; cmd_id?: string; state?: string })
    .filter((l) => l.cmd_id && l.src_job && l.state !== "failed");
  const cmdIds = rows.map((r) => r.cmd_id!);
  const postOf = new Map<string, string>();
  for (let i = 0; i < cmdIds.length; i += 100) {
    const { data } = await db.from("vps_commands").select("id,result").in("id", cmdIds.slice(i, i + 100));
    for (const c of data ?? []) { const pid = (c.result as { post_id?: string } | null)?.post_id; if (pid) postOf.set(c.id, pid); }
  }
  const postIds = [...new Set(postOf.values())];
  const metrics = new Map<string, { views: number; avg: number; due_at: string; status: string }>();
  for (let i = 0; i < postIds.length; i += 100) {
    const { data } = await db.from("vps_mirror").select("row_key,data").eq("user_id", uid).eq("kind", "buffer:posts").in("row_key", postIds.slice(i, i + 100));
    for (const m of data ?? []) {
      const d = m.data as { status?: string; due_at?: string; metrics?: { type?: string; value?: number }[] };
      const v = (t: string) => Number(d.metrics?.find((x) => x.type === t)?.value ?? 0);
      metrics.set(m.row_key, { views: v("views"), avg: v("averageTimeWatched"), due_at: d.due_at ?? "", status: d.status ?? "" });
    }
  }
  const srcs = rows.map((r) => r.src_job!);
  const hl = new Map<string, { monitor_id: string; reason: string | null }>();
  for (let i = 0; i < srcs.length; i += 100) {
    const { data } = await db.from("live_highlights").select("job_id,monitor_id,reason").in("job_id", srcs.slice(i, i + 100));
    for (const h of data ?? []) hl.set(h.job_id as string, { monitor_id: h.monitor_id as string, reason: (h.reason as string | null) ?? null });
  }
  const posts: PostStat[] = rows.flatMap((r) => {
    const m = metrics.get(postOf.get(r.cmd_id!) ?? "");
    if (!m || m.status !== "sent" || !m.due_at || Date.now() - Date.parse(m.due_at) < SETTLE_MS) return [];
    const h = hl.get(r.src_job!);
    return [{ src: r.src_job!, monitor_id: h?.monitor_id ?? null, account: r.account ?? "", views: m.views, avg_watch_s: m.avg, due_at: m.due_at, reason: h?.reason ?? null }];
  });
  const byMonitor: Audience["byMonitor"] = {};
  for (const id of new Set(posts.map((p) => p.monitor_id).filter(Boolean) as string[])) {
    const v = posts.filter((p) => p.monitor_id === id).map((p) => p.views);
    byMonitor[id] = { n: v.length, median: median(v) };
  }
  const value = { posts, median: median(posts.map((p) => p.views)), byMonitor };
  cache = { uid, at: Date.now(), value };
  return value;
}
