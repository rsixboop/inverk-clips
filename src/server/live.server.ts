// Live highlight ingestion: YouTube Data API chat polling (needs YOUTUBE_API_KEY) and anonymous Twitch
// IRC chat sampling (no credentials; live status via the Twitch connector when linked). Each monitor is
// advanced under a fenced lease; spike windows are upserted as soon as their bucket closes.
import { pollBackoff } from "@/lib/recorder-policy";
import { emptyDetector, feed, parseLiveInput, countTwitchEmotes, countYoutubeEmotes, type ChatEvent, type DetectorState, type Window } from "@/lib/live-detect";

type Admin = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
type Monitor = { id: string; user_id: string; platform: string; input: string; channel_id: string | null; channel_title: string | null; live_video_id: string | null;
  live_chat_id: string | null; status: string; page_token: string | null; stream_started_at: string | null; stats: any; media_mode: string; messages_seen: number; poll_failures: number; observation: string };
type Patch = Record<string, unknown>;
const YT = "https://www.googleapis.com/youtube/v3";
const OFFLINE_RECHECK_MS = 15 * 60_000; // search.list costs 100 quota units; 96/day fits the default 10k quota
export const youtubeConfigured = () => Boolean(process.env["YOUTUBE_API_KEY"]);
export const twitchHelixConfigured = () => Boolean(process.env["TWITCH_API_KEY"] && process.env["LOVABLE_API_KEY"]);

class LiveError extends Error { constructor(msg: string, public kind: "offline" | "blocked" | "retry") { super(msg); } }

async function yt(path: string, q: Record<string, string>) {
  const key = process.env["YOUTUBE_API_KEY"]; if (!key) throw new LiveError("Не подключено: YOUTUBE_API_KEY", "blocked");
  const r = await fetch(`${YT}/${path}?${new URLSearchParams({ ...q, key })}`, { signal: AbortSignal.timeout(10_000) });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = body?.error?.errors?.[0]?.reason ?? r.status;
    if (["liveChatEnded", "liveChatNotFound", "liveChatDisabled"].includes(reason)) throw new LiveError(`Чат эфира недоступен: ${reason}`, "offline");
    if (reason === "quotaExceeded" || reason === "rateLimitExceeded") throw new LiveError(`YouTube: лимит квоты (${reason})`, "retry");
    throw new LiveError(`YouTube API ${r.status}: ${String(body?.error?.message ?? reason).slice(0, 160)}`, r.status >= 500 ? "retry" : "blocked");
  }
  return body;
}

export async function youtubeStep(m: Monitor): Promise<{ patch: Patch; events: ChatEvent[]; continuous: boolean }> {
  if (!m.live_chat_id) {
    const p = parseLiveInput(m.input); if (!p || p.platform !== "youtube") throw new LiveError("Не распознан YouTube-адрес", "blocked");
    let videoId = m.status === "offline" && m.channel_id ? undefined : p.videoId, channelId = p.channelId ?? m.channel_id ?? undefined, title = m.channel_title;
    if (!videoId) {
      if (!channelId) {
        const c = await yt("channels", { part: "snippet", forHandle: p.handle ?? "" });
        if (!c.items?.length) throw new LiveError("Канал не найден", "blocked");
        channelId = c.items[0].id; title = c.items[0].snippet?.title ?? null;
      }
      const s = await yt("search", { part: "id", channelId: channelId ?? "", eventType: "live", type: "video", maxResults: "1" });
      videoId = s.items?.[0]?.id?.videoId;
      if (!videoId) return { patch: { status: "offline", status_detail: "Канал сейчас не в эфире; повторная проверка через 15 мин", channel_id: channelId, channel_title: title, next_poll_at: iso(OFFLINE_RECHECK_MS) }, events: [], continuous: true };
    }
    const v = await yt("videos", { part: "snippet,liveStreamingDetails", id: videoId });
    const it = v.items?.[0]; const d = it?.liveStreamingDetails;
    if (!d?.actualStartTime || d.actualEndTime) return { patch: { status: "offline", status_detail: d?.actualEndTime ? "Эфир завершён" : "Видео не в эфире", live_video_id: videoId, channel_id: it?.snippet?.channelId ?? channelId, next_poll_at: iso(OFFLINE_RECHECK_MS), ...(p.videoId ? {} : {}) }, events: [], continuous: true };
    return { patch: { status: "live", status_detail: "Эфир найден, читаю чат", live_video_id: videoId, live_chat_id: d.activeLiveChatId ?? null, channel_id: it.snippet.channelId,
      channel_title: it.snippet.channelTitle ?? title, stream_started_at: d.actualStartTime ?? null, page_token: null, next_poll_at: iso(d.activeLiveChatId ? 0 : 120_000) }, events: [], continuous: true };
  }
  const q: Record<string, string> = { liveChatId: m.live_chat_id, part: "snippet,authorDetails", maxResults: "2000" };
  if (m.page_token) q["pageToken"] = m.page_token;
  try {
    const r = await yt("liveChat/messages", q);
    const events: ChatEvent[] = (r.items ?? []).filter((i: any) => i.snippet?.type === "textMessageEvent" || i.snippet?.type === "superChatEvent")
      .map((i: any) => ({ ts: Date.parse(i.snippet.publishedAt), author: i.authorDetails?.channelId ?? i.snippet.authorChannelId, emotes: countYoutubeEmotes(i.snippet.displayMessage ?? ""), text: i.snippet.displayMessage ?? "" }));
    if (r.offlineAt) return { patch: { status: "offline", status_detail: "Эфир завершён", live_chat_id: null, page_token: null, next_poll_at: iso(OFFLINE_RECHECK_MS) }, events, continuous: true };
    // Respect the API's pollingIntervalMillis (never faster than 5s).
    return { patch: { status: "live", status_detail: `Чат: ${events.length} сообщ. за опрос`, page_token: r.nextPageToken ?? m.page_token, next_poll_at: iso(Math.max(5000, Number(r.pollingIntervalMillis) || 5000)) }, events, continuous: true };
  } catch (e) {
    if (e instanceof LiveError && e.kind === "offline") return youtubeStep({ ...m, live_chat_id: null, page_token: null });
    throw e;
  }
}

async function twitchStatus(login: string): Promise<{ live: boolean; startedAt?: string; title?: string; game?: string } | null> {
  if (!twitchHelixConfigured()) return null;
  const r = await fetch(`https://connector-gateway.lovable.dev/twitch/streams?user_login=${encodeURIComponent(login)}`, {
    headers: { Authorization: `Bearer ${process.env["LOVABLE_API_KEY"]}`, "X-Connection-Api-Key": process.env["TWITCH_API_KEY"]! }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new LiveError(`Twitch API ${r.status}: ${(await r.text()).slice(0, 160)}`, r.status >= 500 ? "retry" : "blocked");
  const s = (await r.json() as any).data?.[0];
  return s ? { live: true, startedAt: s.started_at, title: s.user_name, ...(s.game_name ? { game: String(s.game_name).slice(0, 120) } : {}) } : { live: false };
}

/** Anonymous read-only IRC session (Twitch documents justinfan logins for read-only chat). */
export function sampleTwitchChat(login: string, ms: number): Promise<{ events: ChatEvent[]; joined: boolean }> {
  return new Promise((resolve) => {
    const events: ChatEvent[] = []; let joined = false; let done = false;
    const ws = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
    const finish = () => { if (done) return; done = true; try { ws.close(); } catch { /* closed */ } resolve({ events, joined }); };
    const timer = setTimeout(finish, ms);
    ws.addEventListener("open", () => { ws.send("CAP REQ :twitch.tv/tags"); ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`); ws.send(`JOIN #${login}`); });
    ws.addEventListener("message", (ev) => {
      for (const line of String(ev.data).split("\r\n")) {
        if (line.startsWith("PING")) ws.send("PONG :tmi.twitch.tv");
        else if (line.includes(` JOIN #${login}`) || line.includes(" 366 ")) joined = true;
        else if (line.includes(" PRIVMSG #")) {
          const tags = Object.fromEntries(line.slice(1, line.indexOf(" ")).split(";").map((kv) => kv.split("=") as [string, string]));
          const author = tags["user-id"] || line.split("!")[0]!; const ts = Number(tags["tmi-sent-ts"]) || Date.now();
          const text = line.slice(line.indexOf(" :", line.indexOf(" PRIVMSG #")) + 2);
          events.push({ ts, author, emotes: countTwitchEmotes(tags["emotes"]), text });
        }
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); finish(); });
    ws.addEventListener("close", () => { clearTimeout(timer); finish(); });
  });
}

export async function twitchStep(m: Monitor, sampleMs: number): Promise<{ patch: Patch; events: ChatEvent[]; continuous: boolean; game?: string | undefined }> {
  const p = parseLiveInput(m.input); if (!p || p.platform !== "twitch") throw new LiveError("Не распознан Twitch-адрес", "blocked");
  const st = await twitchStatus(p.login);
  if (st && !st.live) return { patch: { status: "offline", status_detail: "Канал не в эфире (Twitch API)", channel_id: p.login, next_poll_at: iso(2 * 60_000) }, events: [], continuous: false };
  const { events, joined } = await sampleTwitchChat(p.login, sampleMs);
  if (!joined) throw new LiveError("Не удалось подключиться к чату Twitch", "retry");
  const statusNote = st ? "Эфир подтверждён Twitch API" : "Статус эфира не проверен (нет подключения Twitch); чат читается анонимно";
  return { patch: { status: st ? "live" : "resolving", observation: st ? "live" : "unknown", observation_error: st ? null : "Twitch Helix connection missing; IRC does not prove live status", status_detail: `${statusNote} · выборка ${Math.round(sampleMs / 1000)} с: ${events.length} сообщ.`, channel_id: p.login, channel_title: st?.title ?? p.login,
    ...(st?.startedAt ? { stream_started_at: st.startedAt } : {}), next_poll_at: iso(st ? 60_000 : 120_000) }, events, continuous: false, game: st?.game };
}

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

async function persistWindows(db: Admin, m: Monitor, started: string | null, windows: Window[], events: ChatEvent[] = []) {
  const { chatSample, inStreamWarmup } = await import("@/lib/moment");
  for (const w of windows) {
    if (inStreamWarmup(w.start, started)) continue; // stream-start greetings, and no recording yet
    // What chat typed at the peak (for the moment judge); kept in `detail` until the recorder writes its decision.
    const sample = chatSample(events, w.peak);
    const row = { monitor_id: m.id, user_id: m.user_id, start_at: new Date(w.start).toISOString(), end_at: new Date(w.end).toISOString(), peak_at: new Date(w.peak).toISOString(),
      offset_s: started ? Math.max(0, (w.start - Date.parse(started)) / 1000) : null, score: w.score, chatters: w.chatters, emotes: w.emotes,
      status: m.media_mode === "timestamp_only" ? "timestamp_only" : "awaiting_media", updated_at: new Date().toISOString(), ...(sample ? { detail: sample } : {}) };
    // Upsert on (monitor_id,start_at): a merged window only extends end/peak; never resets clip progress.
    const { data: existing } = await db.from("live_highlights").select("id,status").eq("monitor_id", m.id).eq("start_at", row.start_at).maybeSingle();
    if (existing) await db.from("live_highlights").update({ end_at: row.end_at, peak_at: row.peak_at, score: row.score, chatters: row.chatters, emotes: row.emotes, updated_at: row.updated_at, ...(sample ? { detail: sample } : {}) }).eq("id", existing.id).in("status", ["timestamp_only", "awaiting_media"]);
    else await db.from("live_highlights").insert(row);
  }
}

/** Advance one monitor once under a lease. Returns false when it could not be claimed. */
export async function advanceMonitor(db: Admin, id: string, sampleMs: number): Promise<boolean> {
  const lease = crypto.randomUUID(), now = new Date().toISOString();
  const { data: claimed } = await db.from("live_monitors").update({ lease, lease_until: iso(sampleMs + 30_000) }).eq("id", id).eq("enabled", true).is("archived_at", null).not("status", "eq", "stopped")
    .lte("next_poll_at", now).or(`lease_until.is.null,lease_until.lt.${now}`).select("*").maybeSingle();
  if (!claimed) return false;
  const m = claimed as unknown as Monitor;
  const { data: control } = await db.from("recorder_controls").select("paused").eq("user_id", m.user_id).maybeSingle();
  if (control?.paused) { await db.from("live_monitors").update({ lease: null, lease_until: null }).eq("id", id).eq("lease", lease); return false; }
  let patch: Patch;
  try {
    const step: { patch: Patch; events: ChatEvent[]; continuous: boolean; game?: string | undefined } = m.platform === "youtube" ? await youtubeStep(m) : await twitchStep(m, sampleMs);
    if (step.game) await recordTwitchGame(db, m, step.game).catch(() => undefined);
    const state: DetectorState = m.stats?.detector ?? emptyDetector();
    const windows = feed(state, step.events, Date.now(), step.continuous);
    await persistWindows(db, m, (step.patch["stream_started_at"] as string | undefined) ?? m.stream_started_at, windows, step.events);
    patch = { observation: step.patch["observation"] ?? (step.patch["status"] === "live" ? "live" : step.patch["status"] === "offline" ? "offline" : "unknown"), observed_at: new Date().toISOString(), observation_error: null, poll_failures: 0, ...step.patch, stats: { ...m.stats, detector: state, last_batch: step.events.length, threshold: Math.round((Math.max(8, state.mean + 3 * Math.sqrt(state.var) + 2)) * 10) / 10 },
      messages_seen: m.messages_seen + step.events.length, last_poll_at: new Date().toISOString() };
  } catch (e) {
    const le = e instanceof LiveError ? e : new LiveError(String((e as Error)?.message ?? e).slice(0, 200), "retry");
    patch = { observation: "unknown", observation_error: le.message, poll_failures: m.poll_failures + 1, status: le.kind === "blocked" ? "blocked" : m.status === "resolving" ? "resolving" : m.status, status_detail: le.message, next_poll_at: iso(le.kind === "blocked" ? 15 * 60_000 : pollBackoff(m.poll_failures + 1)), last_poll_at: new Date().toISOString() };
  }
  if (patch["observation"] === "live") patch["confirmed_live_at"] = patch["observed_at"];
  // Fenced write: a stopped monitor or a newer lease discards this result.
  const { data: saved } = await db.from("live_monitors").update({ ...patch, lease: null, lease_until: null }).eq("id", id).eq("lease", lease).eq("enabled", true).is("archived_at", null).neq("status", "stopped").select("id").maybeSingle();
  if (saved && typeof patch["observed_at"] === "string") {
    const { error } = await db.rpc("record_stream_observation", { p_monitor: id, p_at: patch["observed_at"] });
    if (error) console.error("stream observation persistence failed", error.code);
  }
  return true;
}

import { TWITCH_NOTE } from "@/lib/categories";
/** The streamer-chosen Twitch category is authoritative for "what game is this clip". Logged into the scene timeline
 * (activity "unknown" + TWITCH_NOTE, confidence 1) when it changes, at most every 5 minutes otherwise. */
async function recordTwitchGame(db: Admin, m: Monitor, game: string) {
  const { data: last } = await db.from("live_scene_checks").select("game,frame_at").eq("monitor_id", m.id).eq("note", TWITCH_NOTE).order("frame_at", { ascending: false }).limit(1).maybeSingle();
  if (last && last.game === game && Date.now() - Date.parse(last.frame_at) < 5 * 60_000) return;
  const at = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  await db.from("live_scene_checks").upsert({ monitor_id: m.id, user_id: m.user_id, frame_at: at, game, activity: "unknown", confidence: 1, note: TWITCH_NOTE }, { onConflict: "monitor_id,frame_at" });
}

/** Background drain: advance every due monitor in parallel within the budget. */
/** Monitors one minute tick can keep fresh: a Worker holds at most 6 open connections (each Twitch chat sample is one
 *  IRC socket), so 6 slots each take the next due monitor as soon as they are free. Offline checks return in ~1 s; a
 *  live channel keeps its 18 s sample (shorter samples would see fewer distinct chatters per spike). The old fixed
 *  batch waited for the slowest of 6 monitors, so a tick advanced only 6 monitors in total: at 20 monitors live
 *  channels went >5 min without an observation, capture eligibility lapsed and the recorder dropped their buffers
 *  ("Нет ссылки на эфир", then "Нет записи до этого момента"). */
export const LIVE_SLOTS = 6, LIVE_SAMPLE_MS = 18_000;
export async function drainLive(budgetMs: number, userId?: string) {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const deadline = Date.now() + budgetMs;
  const { data: controls } = await db.from("recorder_controls").select("user_id").eq("paused", true).limit(1000);
  let q = db.from("live_monitors").select("id,user_id,status").eq("enabled", true).is("archived_at", null).neq("status", "stopped").lte("next_poll_at", new Date().toISOString()).order("next_poll_at").limit(60);
  if (userId) q = q.eq("user_id", userId);
  const { data } = await q;
  const queue = (data ?? []).filter((r) => !(controls ?? []).some((c) => c.user_id === r.user_id));
  let advanced = 0;
  const slot = async () => {
    for (;;) {
      const left = deadline - Date.now() - 2_000;
      // A live channel needs a full sample; with less time left only quick offline checks are taken.
      const i = queue.findIndex((r) => r.status !== "live" || left >= LIVE_SAMPLE_MS);
      if (i < 0 || left < 3_000) return;
      const [r] = queue.splice(i, 1);
      if (await advanceMonitor(db, r!.id as string, Math.min(LIVE_SAMPLE_MS, Math.max(5_000, left))).catch((e) => { console.error("live monitor", e); return false; })) advanced++;
    }
  };
  await Promise.all(Array.from({ length: LIVE_SLOTS }, slot));
  return advanced;
}
