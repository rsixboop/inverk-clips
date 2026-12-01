// Collects the raw rows for the analytics page (read-only, user-scoped, paged past the 1000-row API limit) and hands
// them to the pure `buildAnalytics`. Cached per user/period for 2 minutes: the page is opened often, data moves slowly.
import { buildAnalytics, type Analytics, type Raw } from "@/lib/analytics";
import { tzOffsetMinutes } from "@/lib/autopost";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
const cache = new Map<string, { at: number; v: Analytics }>();
export function dropAnalyticsCache(uid: string) { for (const k of [...cache.keys()]) if (k.startsWith(uid + ":")) cache.delete(k); }

async function paged<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, max = 20_000): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < max; i += 1000) {
    const { data, error } = await q(i, i + 999);
    if (error) throw new Error("analytics: " + String((error as { message?: string }).message ?? error));
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function analyticsFor(uid: string, days: number): Promise<Analytics> {
  const key = `${uid}:${days}`; const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const { supabaseAdmin: db } = (await import("@/integrations/supabase/client.server")) as { supabaseAdmin: Db };
  const now = Date.now();
  const since = new Date(now - days * 86_400_000 - 3_600_000).toISOString();
  const since2 = new Date(now - 2 * days * 86_400_000 - 3_600_000).toISOString();

  const [mons, hls, jobs, packs, ledger, ratings, mirror, ai] = await Promise.all([
    db.from("live_monitors").select("id,channel_title,input,media_mode,archived_at,status,recorder_state").eq("user_id", uid).limit(500),
    paged((a, b) => db.from("live_highlights").select("monitor_id,trigger,status,detail,created_at,job_id").eq("user_id", uid).gte("created_at", since).order("created_at").range(a, b)),
    paged((a, b) => db.from("jobs").select("id,created_at,pf:plan->>packaged_from,cat:plan->category->>name").eq("user_id", uid).eq("route", "live").in("status", ["completed", "succeeded"]).gte("created_at", since2).order("created_at").range(a, b)),
    paged((a, b) => db.from("provider_configs").select("provider,settings").eq("user_id", uid).like("provider", "pack:%").range(a, b)),
    paged((a, b) => db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "autopost:%").range(a, b)),
    paged((a, b) => db.from("provider_configs").select("provider,settings").eq("user_id", uid).like("provider", "rating:%").range(a, b)),
    paged((a, b) => db.from("vps_mirror").select("kind,row_key,data,updated_at").eq("user_id", uid).in("kind", ["buffer:posts", "buffer:channels", "youtube:channels", "youtube:videos"]).range(a, b)),
    db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "ai").maybeSingle(),
  ]);

  const ledgerRows = ledger.map((r) => r.settings as { job_id?: string; src_job?: string; account?: string; state?: string; at?: string; cmd_id?: string }).filter((l) => l.job_id);
  const cmdIds = ledgerRows.map((l) => l.cmd_id).filter(Boolean) as string[];
  const postOfCmd: Record<string, string> = {};
  for (let i = 0; i < cmdIds.length; i += 200) {
    const { data } = await db.from("vps_commands").select("id,result").eq("user_id", uid).in("id", cmdIds.slice(i, i + 200));
    for (const c of data ?? []) { const pid = (c.result as { post_id?: string } | null)?.post_id; if (pid) postOfCmd[c.id] = pid; }
  }

  const metric = (d: { metrics?: { type?: string; value?: number }[] }, t: string) => Number(d.metrics?.find((x) => x.type === t)?.value ?? 0) || 0;
  const s = (ai.data?.settings ?? {}) as { daily_cap_usd?: number; day?: string; spent_usd?: number; calls?: number; by_task?: Record<string, { calls: number; usd: number }>; prev?: { day?: string; spent_usd?: number; calls?: number }; history?: { day: string; spent_usd: number; calls: number; by_task?: Record<string, { calls: number; usd: number }> }[] };
  const aiDays = new Map<string, { day: string; usd: number; calls: number; by_task?: Record<string, { calls: number; usd: number }> }>();
  if (s.prev?.day) aiDays.set(s.prev.day, { day: s.prev.day, usd: Number(s.prev.spent_usd ?? 0), calls: Number(s.prev.calls ?? 0) });
  for (const h of s.history ?? []) aiDays.set(h.day, { day: h.day, usd: Number(h.spent_usd ?? 0), calls: Number(h.calls ?? 0), ...(h.by_task ? { by_task: h.by_task } : {}) });
  if (s.day) aiDays.set(s.day, { day: s.day, usd: Number(s.spent_usd ?? 0), calls: Number(s.calls ?? 0), by_task: s.by_task ?? {} });

  const raw: Raw = {
    monitors: (mons.data ?? []).map((m) => ({ id: m.id, name: m.channel_title || m.input, archived: !!m.archived_at, mode: m.media_mode, live: m.status === "live",
      recorder: (m.recorder_state ?? null) as Raw["monitors"][number]["recorder"] })),
    highlights: hls.map((h) => ({ monitor_id: h.monitor_id, trigger: h.trigger, status: h.status, detail: h.detail, created_at: h.created_at, job_id: h.job_id })),
    clips: (jobs as { id: string; created_at: string; pf: string | null; cat: string | null }[]).map((j) => ({ id: j.id, created_at: j.created_at, packaged_from: j.pf ?? null, category: j.cat ?? null })),
    packs: packs.map((p) => { const v = p.settings as { state?: string; out_job?: string }; return { src: p.provider.slice(5), state: v.state ?? "", out_job: v.out_job ?? null }; }),
    ledger: ledgerRows.map((l) => ({ job_id: l.job_id!, src: l.src_job ?? null, account: l.account ?? "", state: l.state ?? "", at: l.at ?? "", cmd_id: l.cmd_id ?? null })),
    safety: {},
    ratings: Object.fromEntries(ratings.map((r) => [r.provider.slice(7), Number((r.settings as { v?: number }).v ?? 0)]).filter(([, v]) => v)),
    postOfCmd,
    posts: mirror.filter((m) => m.kind === "buffer:posts").map((m) => {
      const d = m.data as { channel?: string; status?: string; sent_at?: string; due_at?: string; text?: string; external_link?: string; metrics?: { type?: string; value?: number }[] };
      return { id: m.row_key, channel: d.channel ?? "", status: d.status ?? "", sent_at: d.sent_at ?? null, due_at: d.due_at ?? null, text: d.text ?? "", link: d.external_link ?? null,
        views: metric(d, "views"), avg_watch: metric(d, "averageTimeWatched"), likes: metric(d, "reactions"), comments: metric(d, "comments"), shares: metric(d, "shares") };
    }),
    channels: mirror.filter((m) => m.kind === "buffer:channels").map((m) => { const d = m.data as { name?: string; service?: string }; return { id: m.row_key, name: d.name ?? m.row_key.slice(0, 6), service: d.service ?? "" }; }),
    ai: { cap: Number(s.daily_cap_usd ?? 2), days: [...aiDays.values()].sort((a, b) => a.day.localeCompare(b.day)) },
    ytChannels: mirror.filter((m) => m.kind === "youtube:channels").map((m) => { const d = m.data as { title?: string; subscribers?: number }; return { id: m.row_key, name: d.title ?? m.row_key.slice(0, 8), subscribers: typeof d.subscribers === "number" ? d.subscribers : null }; }),
    ytVideos: mirror.filter((m) => m.kind === "youtube:videos").map((m) => { const d = m.data as { channel?: string; views?: number; likes?: number; comments?: number; published_at?: string; privacy?: string };
      return { id: m.row_key, channel: d.channel ?? "", views: Number(d.views ?? 0), likes: Number(d.likes ?? 0), comments: Number(d.comments ?? 0), published_at: d.published_at ?? null, privacy: d.privacy ?? null }; }),
    synced: {
      buffer: mirror.filter((m) => m.kind === "buffer:posts").reduce<string | null>((a, m) => (!a || (m.updated_at as string) > a ? (m.updated_at as string) : a), null),
      youtube: mirror.filter((m) => m.kind === "youtube:videos").reduce<string | null>((a, m) => (!a || (m.updated_at as string) > a ? (m.updated_at as string) : a), null),
    },
  };
  const v = buildAnalytics(raw, days, now, tzOffsetMinutes(new Date(now)));
  cache.set(key, { at: Date.now(), v });
  return v;
}
