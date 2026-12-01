// Pipeline analytics (owner 2026-11-30: "all the analytics we can, easy to navigate"). Pure aggregation over raw rows
// the server collects (analytics.server.ts), so every number on the page is testable and comes from one place.

export type RawMonitor = { id: string; name: string; archived: boolean; mode: string; recorder: { version?: string; capture_state?: string; buffer_s?: number; error?: string | null; quality?: string | null; at?: string } | null; live: boolean };
export type RawHighlight = { monitor_id: string; trigger: string | null; status: string; detail: string | null; created_at: string; job_id: string | null };
export type RawClip = { id: string; created_at: string; packaged_from: string | null; category: string | null };
export type RawPack = { src: string; state: string; out_job: string | null };
export type RawLedger = { job_id: string; src: string | null; account: string; state: string; at: string; cmd_id: string | null };
export type RawPost = { id: string; channel: string; status: string; sent_at: string | null; due_at: string | null; text: string; link: string | null; views: number; avg_watch: number; likes: number; comments: number; shares: number };
export type RawChannel = { id: string; name: string; service: string };
export type RawYtVideo = { id: string; channel: string; views: number; likes: number; comments: number; published_at: string | null; privacy: string | null };
export type RawYtChannel = { id: string; name: string; subscribers: number | null };
export type RawAiDay = { day: string; usd: number; calls: number; by_task?: Record<string, { calls: number; usd: number }> };
export type Raw = {
  monitors: RawMonitor[]; highlights: RawHighlight[]; clips: RawClip[]; packs: RawPack[]; ledger: RawLedger[];
  safety: Record<string, string>; ratings: Record<string, number>; postOfCmd: Record<string, string>;
  posts: RawPost[]; channels: RawChannel[]; ai: { cap: number; days: RawAiDay[] };
  ytVideos?: RawYtVideo[]; ytChannels?: RawYtChannel[]; synced?: { buffer: string | null; youtube: string | null };
};

/** Why a moment did not become a clip. Order = display order. */
export const DROPS = [
  { key: "off_category", label: "Не наша категория", hint: "Стример играл не в ваши категории — не нарезаем ради экономии" },
  { key: "ai_rejected", label: "ИИ отсеял", hint: "Слабый момент, рутина (меню, болтовня) или нет подтверждения в кадре" },
  { key: "few_chatters", label: "Мало зрителей в чате", hint: "Всплеск дали единицы зрителей" },
  { key: "rec_loss", label: "Дыра в записи", hint: "Нет видео на VPS на этот момент: начало записи, разрыв, обрывок, сбой ffmpeg" },
  { key: "timestamp_only", label: "Канал без записи", hint: "Режим «только таймкоды» — видео не пишется" },
  { key: "pending", label: "Ещё в работе", hint: "Ждёт хвост записи или рекордер" },
  { key: "other", label: "Другое", hint: "Прочие причины" },
] as const;
export type DropKey = (typeof DROPS)[number]["key"];

const LOST_RE = /Нет записи до|удалено из буфера|разрыв|Обрывок|ffmpeg|Command '/i;
export function dropReason(h: Pick<RawHighlight, "status" | "detail">): DropKey | null {
  if (h.status === "done") return null;
  if (h.status === "timestamp_only") return "timestamp_only";
  if (h.status !== "unavailable") return "pending";
  const d = h.detail ?? "";
  if (/не входит в ваши категории/i.test(d)) return "off_category";
  if (LOST_RE.test(d)) return "rec_loss";
  if (/мало уникальных/i.test(d)) return "few_chatters";
  if (/слабый момент|рутина|нет уверенного подтверждения|пропущено/i.test(d)) return "ai_rejected";
  return "other";
}

export type Bucket = { t: number; label: string; moments: number; clips: number; lost: number; posts: number; views: number; ai_usd: number | null };
export type Row = { moments: number; clips: number; packaged: number; posted: number; views: number; avgViews: number | null; avgWatch: number | null; likes: number; dislikes: number };
export type StreamerRow = Row & { id: string; name: string; archived: boolean; mode: string; lost: number; aiRejected: number; offCategory: number };
export type Analytics = {
  period: { days: number; from: string; to: string; hourly: boolean };
  kpi: { moments: number; clips: number; packaged: number; posted: number; scheduled: number; views: number; avgViews: number | null; avgWatch: number | null; aiUsd: number | null; aiSince: string | null; likes: number; dislikes: number; prev: { clips: number; posted: number; views: number } };
  funnel: { key: string; label: string; value: number; hint: string }[];
  drops: { key: DropKey; label: string; hint: string; value: number }[];
  series: Bucket[];
  accounts: { id: string; name: string; service: string; sent: number; scheduled: number; views: number; avgViews: number | null; avgWatch: number | null; likes: number; comments: number; shares: number }[];
  topPosts: { id: string; account: string; text: string; streamer: string | null; category: string | null; trigger: string | null; views: number; avgWatch: number; likes: number; comments: number; link: string | null; sent_at: string | null }[];
  streamers: StreamerRow[];
  categories: (Row & { name: string })[];
  triggers: (Row & { trigger: string })[];
  costs: { cap: number; todayUsd: number; todayCalls: number; byTask: { task: string; usd: number; calls: number }[]; days: { day: string; usd: number }[] };
  /** All-time audience numbers per channel (TikTok via Buffer metrics, YouTube via Data API), with sync times. */
  reach: {
    totals: { views: number; likes: number; comments: number; posts: number; tiktokViews: number; youtubeViews: number; tiktokLikes: number; youtubeLikes: number };
    channels: { platform: "tiktok" | "youtube"; id: string; name: string; posts: number; views: number; likes: number; comments: number; avgViews: number | null; subscribers: number | null; best: { title: string; views: number; link: string | null } | null }[];
    synced: { buffer: string | null; youtube: string | null };
  };
  recording: { id: string; name: string; state: string; buffer_s: number; quality: string | null; version: string | null; error: string | null; live: boolean; lost: number; clips: number }[];
};

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const DAY = 86_400_000, HOUR = 3_600_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
export const TRIGGER_LABEL: Record<string, string> = { chat: "Всплеск чата", speech: "Речь стримера", vision: "Событие в кадре" };

export function buildAnalytics(raw: Raw, days: number, now = Date.now(), tzOffsetMin = 0): Analytics {
  const to = now, from = now - days * DAY, prevFrom = from - days * DAY;
  const inP = (iso: string | null | undefined, a = from, b = to) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) && t >= a && t < b; };
  const mon = new Map(raw.monitors.map((m) => [m.id, m]));
  const chName = new Map(raw.channels.map((c) => [c.id, c.name]));
  const hlByJob = new Map(raw.highlights.filter((h) => h.job_id).map((h) => [h.job_id!, h]));
  const clipById = new Map(raw.clips.map((c) => [c.id, c]));
  const packBySrc = new Map(raw.packs.map((p) => [p.src, p]));
  const srcOfPacked = new Map(raw.packs.filter((p) => p.out_job).map((p) => [p.out_job!, p.src]));
  const postById = new Map(raw.posts.map((p) => [p.id, p]));
  // A published post → its source clip (ledger → Buffer command → post id).
  const srcOfPost = new Map<string, string>();
  for (const l of raw.ledger) { const pid = l.cmd_id ? raw.postOfCmd[l.cmd_id] : undefined; const src = l.src ?? srcOfPacked.get(l.job_id) ?? null; if (pid && src) srcOfPost.set(pid, src); }
  const sentAt = (p: RawPost) => p.sent_at ?? p.due_at;
  const sent = raw.posts.filter((p) => p.status === "sent" && inP(sentAt(p)));
  const sentPrev = raw.posts.filter((p) => p.status === "sent" && inP(sentAt(p), prevFrom, from));
  const hls = raw.highlights.filter((h) => inP(h.created_at));
  const srcClips = raw.clips.filter((c) => !c.packaged_from);
  const clipsP = srcClips.filter((c) => inP(c.created_at));
  const packagedP = clipsP.filter((c) => packBySrc.get(c.id)?.state === "done");
  const ledgerBySrc = new Map<string, RawLedger>();
  for (const l of raw.ledger) { const src = l.src ?? srcOfPacked.get(l.job_id); if (src && l.state !== "failed") ledgerBySrc.set(src, l); }
  const publishedSrc = new Set([...srcOfPost.entries()].filter(([pid]) => postById.get(pid)?.status === "sent").map(([, src]) => src));

  // Views attribution helpers
  const metaOfSrc = (src: string | undefined | null) => {
    const h = src ? hlByJob.get(src) : undefined;
    return { monitor: h?.monitor_id ?? null, trigger: h?.trigger ?? null, category: (src ? clipById.get(src)?.category : null) ?? null };
  };

  const rowFor = (clipIds: string[], posts: RawPost[], moments: number): Row => {
    const ratings = clipIds.map((id) => raw.ratings[id]).filter((v) => v != null);
    const v = posts.map((p) => p.views);
    return { moments, clips: clipIds.length, packaged: clipIds.filter((id) => packBySrc.get(id)?.state === "done").length, posted: posts.length,
      views: v.reduce((a, b) => a + b, 0), avgViews: avg(v), avgWatch: avg(posts.map((p) => p.avg_watch).filter((x) => x > 0)),
      likes: ratings.filter((x) => x > 0).length, dislikes: ratings.filter((x) => x < 0).length };
  };

  // KPIs
  const aiDays = raw.ai.days.filter((d) => { const t = Date.parse(d.day + "T12:00:00Z"); return t >= from - DAY / 2 && t <= to; });
  const allRatings = clipsP.map((c) => raw.ratings[c.id]).filter((v) => v != null);
  const kpi = {
    moments: hls.length, clips: clipsP.length, packaged: packagedP.length, posted: sent.length,
    scheduled: raw.posts.filter((p) => p.status === "scheduled").length,
    views: sent.reduce((a, p) => a + p.views, 0), avgViews: avg(sent.map((p) => p.views)), avgWatch: avg(sent.map((p) => p.avg_watch).filter((x) => x > 0)),
    aiUsd: aiDays.length ? r2(aiDays.reduce((a, d) => a + d.usd, 0)) : null, aiSince: raw.ai.days[0]?.day ?? null,
    likes: allRatings.filter((x) => x > 0).length, dislikes: allRatings.filter((x) => x < 0).length,
    prev: { clips: srcClips.filter((c) => inP(c.created_at, prevFrom, from)).length, posted: sentPrev.length, views: sentPrev.reduce((a, p) => a + p.views, 0) },
  };

  // Funnel: the cohort of moments found in the period.
  const recordable = hls.filter((h) => h.status !== "timestamp_only");
  const cut = hls.filter((h) => h.status === "done" && h.job_id);
  const cutIds = cut.map((h) => h.job_id!);
  const funnel = [
    { key: "moments", label: "Моменты найдены", value: hls.length, hint: "Всплески чата, речь, события в кадре" },
    { key: "recordable", label: "С записью эфира", value: recordable.length, hint: "Без каналов «только таймкоды»" },
    { key: "clips", label: "Клип вырезан", value: cut.length, hint: "Прошёл проверку ИИ и есть видео" },
    { key: "packaged", label: "Упакован", value: cutIds.filter((id) => packBySrc.get(id)?.state === "done").length, hint: "Вертикальный ролик с титрами" },
    { key: "queued", label: "Отправлен в Buffer", value: cutIds.filter((id) => ledgerBySrc.has(id)).length, hint: "Стоит в очереди или уже вышел" },
    { key: "published", label: "Опубликован", value: cutIds.filter((id) => publishedSrc.has(id)).length, hint: "Вышел в TikTok (в любой день)" },
  ];
  const dropCount = new Map<DropKey, number>();
  for (const h of hls) { const k = dropReason(h); if (k) dropCount.set(k, (dropCount.get(k) ?? 0) + 1); }
  const drops = DROPS.map((d) => ({ key: d.key, label: d.label, hint: d.hint, value: dropCount.get(d.key) ?? 0 })).filter((d) => d.value > 0).sort((a, b) => b.value - a.value);

  // Time series (hourly for 24 h, daily otherwise), bucketed in the owner's local time.
  const hourly = days <= 1, step = hourly ? HOUR : DAY, off = tzOffsetMin * 60_000;
  const floorT = (t: number) => Math.floor((t + off) / step) * step - off;
  const n = hourly ? 24 : days;
  const start = floorT(to) - (n - 1) * step;
  const series: Bucket[] = Array.from({ length: n }, (_, i) => {
    const t = start + i * step; const d = new Date(t + off);
    const label = hourly ? `${String(d.getUTCHours()).padStart(2, "0")}:00` : `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return { t, label, moments: 0, clips: 0, lost: 0, posts: 0, views: 0, ai_usd: hourly ? null : 0 };
  });
  const at = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; if (!Number.isFinite(t) || t < start) return null; return series[Math.floor((floorT(t) - start) / step)] ?? null; };
  for (const h of raw.highlights) { const b = at(h.created_at); if (!b) continue; b.moments++; if (dropReason(h) === "rec_loss") b.lost++; }
  for (const c of srcClips) { const b = at(c.created_at); if (b) b.clips++; }
  for (const p of raw.posts) if (p.status === "sent") { const b = at(sentAt(p)); if (b) { b.posts++; b.views += p.views; } }
  if (!hourly) for (const d of raw.ai.days) { const b = at(d.day + "T12:00:00Z"); if (b && b.ai_usd != null) b.ai_usd = r2(b.ai_usd + d.usd); }

  // TikTok accounts (current queue + period results)
  const accIds = [...new Set([...raw.channels.map((c) => c.id), ...raw.posts.map((p) => p.channel)])];
  const accounts = accIds.map((id) => {
    const s = sent.filter((p) => p.channel === id); const v = s.map((p) => p.views);
    return { id, name: chName.get(id) ?? id.slice(0, 6), service: raw.channels.find((c) => c.id === id)?.service ?? "tiktok", sent: s.length,
      scheduled: raw.posts.filter((p) => p.channel === id && p.status === "scheduled").length, views: v.reduce((a, b) => a + b, 0), avgViews: avg(v),
      avgWatch: avg(s.map((p) => p.avg_watch).filter((x) => x > 0)), likes: s.reduce((a, p) => a + p.likes, 0), comments: s.reduce((a, p) => a + p.comments, 0), shares: s.reduce((a, p) => a + p.shares, 0) };
  }).filter((a) => a.sent || a.scheduled).sort((a, b) => b.views - a.views || b.scheduled - a.scheduled);

  const topPosts = [...sent].sort((a, b) => b.views - a.views).slice(0, 12).map((p) => {
    const m = metaOfSrc(srcOfPost.get(p.id));
    return { id: p.id, account: chName.get(p.channel) ?? p.channel.slice(0, 6), text: p.text.split("\n")[0]!.slice(0, 140), streamer: m.monitor ? mon.get(m.monitor)?.name ?? null : null,
      category: m.category, trigger: m.trigger, views: p.views, avgWatch: p.avg_watch, likes: p.likes, comments: p.comments, link: p.link, sent_at: sentAt(p) };
  });

  // Per streamer / category / trigger: clips from the period, posts published in the period.
  const sentMeta = sent.map((p) => ({ p, ...metaOfSrc(srcOfPost.get(p.id)) }));
  const streamers: StreamerRow[] = raw.monitors.map((m) => {
    const mh = hls.filter((h) => h.monitor_id === m.id);
    const ids = mh.filter((h) => h.status === "done" && h.job_id).map((h) => h.job_id!);
    const r = rowFor(ids, sentMeta.filter((s) => s.monitor === m.id).map((s) => s.p), mh.length);
    return { ...r, id: m.id, name: m.name, archived: m.archived, mode: m.mode, lost: mh.filter((h) => dropReason(h) === "rec_loss").length,
      aiRejected: mh.filter((h) => dropReason(h) === "ai_rejected").length, offCategory: mh.filter((h) => dropReason(h) === "off_category").length };
  }).filter((s) => s.moments || s.posted || !s.archived).sort((a, b) => b.views - a.views || b.clips - a.clips || b.moments - a.moments);

  const catNames = [...new Set([...clipsP.map((c) => c.category ?? "Без категории"), ...sentMeta.map((s) => s.category ?? "Без категории")])];
  const categories = catNames.map((name) => {
    const ids = clipsP.filter((c) => (c.category ?? "Без категории") === name).map((c) => c.id);
    return { name, ...rowFor(ids, sentMeta.filter((s) => (s.category ?? "Без категории") === name).map((s) => s.p), 0) };
  }).sort((a, b) => b.views - a.views || b.clips - a.clips);

  const trigNames = [...new Set(hls.map((h) => h.trigger ?? "chat"))];
  const triggers = trigNames.map((trigger) => {
    const th = hls.filter((h) => (h.trigger ?? "chat") === trigger);
    const ids = th.filter((h) => h.status === "done" && h.job_id).map((h) => h.job_id!);
    return { trigger, ...rowFor(ids, sentMeta.filter((s) => (s.trigger ?? "chat") === trigger).map((s) => s.p), th.length) };
  }).sort((a, b) => b.clips - a.clips);

  // Costs
  const todayD = raw.ai.days[raw.ai.days.length - 1];
  const costs = {
    cap: raw.ai.cap, todayUsd: r2(todayD?.usd ?? 0), todayCalls: todayD?.calls ?? 0,
    byTask: Object.entries(todayD?.by_task ?? {}).map(([task, v]) => ({ task, usd: r2(v.usd), calls: v.calls })).sort((a, b) => b.usd - a.usd),
    days: raw.ai.days.slice(-30).map((d) => ({ day: d.day, usd: r2(d.usd) })),
  };

  const recording = raw.monitors.filter((m) => !m.archived && m.mode === "recorder").map((m) => {
    const mh = hls.filter((h) => h.monitor_id === m.id);
    return { id: m.id, name: m.name, state: m.recorder?.capture_state ?? "—", buffer_s: Math.round(m.recorder?.buffer_s ?? 0), quality: m.recorder?.quality ?? null,
      version: m.recorder?.version ?? null, error: m.recorder?.capture_state === "idle" && !m.live ? null : m.recorder?.error ?? null, live: m.live, lost: mh.filter((h) => dropReason(h) === "rec_loss").length, clips: mh.filter((h) => h.status === "done").length };
  }).sort((a, b) => Number(b.live) - Number(a.live) || b.lost - a.lost);

  // Reach: every published TikTok post and every YouTube upload of ours, all time.
  const reachCh: Analytics["reach"]["channels"] = [];
  for (const id of new Set(raw.posts.map((p) => p.channel))) {
    const ps = raw.posts.filter((p) => p.channel === id && p.status === "sent");
    if (!ps.length) continue;
    const best = [...ps].sort((x, y) => y.views - x.views)[0]!;
    reachCh.push({ platform: "tiktok", id, name: chName.get(id) ?? id.slice(0, 6), posts: ps.length, views: ps.reduce((a, p) => a + p.views, 0), likes: ps.reduce((a, p) => a + p.likes, 0),
      comments: ps.reduce((a, p) => a + p.comments, 0), avgViews: avg(ps.map((p) => p.views)), subscribers: null, best: { title: best.text.split("\n")[0]!.slice(0, 100), views: best.views, link: best.link } });
  }
  const ytName = new Map((raw.ytChannels ?? []).map((c) => [c.id, c]));
  for (const id of new Set([...(raw.ytChannels ?? []).map((c) => c.id), ...(raw.ytVideos ?? []).map((v) => v.channel)])) {
    const vs = (raw.ytVideos ?? []).filter((v) => v.channel === id);
    const best = [...vs].sort((x, y) => y.views - x.views)[0];
    reachCh.push({ platform: "youtube", id, name: ytName.get(id)?.name ?? id.slice(0, 8), posts: vs.length, views: vs.reduce((a, v) => a + v.views, 0), likes: vs.reduce((a, v) => a + v.likes, 0),
      comments: vs.reduce((a, v) => a + v.comments, 0), avgViews: avg(vs.map((v) => v.views)), subscribers: ytName.get(id)?.subscribers ?? null,
      best: best ? { title: "", views: best.views, link: `https://youtube.com/shorts/${best.id}` } : null });
  }
  reachCh.sort((a, b) => b.views - a.views);
  const sum = (pf: "tiktok" | "youtube" | null, k: "views" | "likes" | "comments" | "posts") => reachCh.filter((c) => !pf || c.platform === pf).reduce((a, c) => a + c[k], 0);
  const reach = { channels: reachCh, synced: raw.synced ?? { buffer: null, youtube: null },
    totals: { views: sum(null, "views"), likes: sum(null, "likes"), comments: sum(null, "comments"), posts: sum(null, "posts"), tiktokViews: sum("tiktok", "views"), youtubeViews: sum("youtube", "views"), tiktokLikes: sum("tiktok", "likes"), youtubeLikes: sum("youtube", "likes") } };

  return { period: { days, from: new Date(from).toISOString(), to: new Date(to).toISOString(), hourly }, kpi, funnel, drops, series, accounts, topPosts, streamers, categories, triggers, costs, reach, recording };
}
