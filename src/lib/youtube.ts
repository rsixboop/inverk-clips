// YouTube Shorts autoposting (owner 2026-11-30): own Data API project, one channel per category, uploads by the VPS
// agent (tokens stay there). Pure rules here: settings shape, daily pacing, Shorts metadata.

export type YtChannelRule = { enabled: boolean; categories: string[]; per_day: number; from: string; to: string };
export type YoutubeSettings = {
  enabled: boolean;
  /** "private" until Google's API audit passes: unaudited projects can only upload private videos anyway. */
  privacy: "private" | "unlisted" | "public";
  channels: Record<string, YtChannelRule>;
  last_run?: string; last_note?: string; packs_day?: string; packs_today?: number;
};
export const YT_DEFAULTS: YoutubeSettings = { enabled: false, privacy: "private", channels: {} };
export const YT_RULE: YtChannelRule = { enabled: true, categories: [], per_day: 3, from: "10:00", to: "23:00" };
export const YT_LEDGER = "ytpost:";
export const YT_CHANNEL_RE = /^UC[\w-]{22}$/;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function sanitizeYoutube(raw: unknown): YoutubeSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<YoutubeSettings>;
  const channels: YoutubeSettings["channels"] = {};
  for (const [id, v] of Object.entries(r.channels ?? {})) {
    if (!YT_CHANNEL_RE.test(id) || !v || typeof v !== "object") continue;
    const x = v as Partial<YtChannelRule>;
    channels[id] = {
      enabled: x.enabled !== false,
      categories: Array.isArray(x.categories) ? x.categories.filter((c): c is string => typeof c === "string").slice(0, 20) : [],
      per_day: Math.min(10, Math.max(0, Math.round(Number(x.per_day ?? YT_RULE.per_day)) || 0)),
      from: HHMM.test(String(x.from)) ? String(x.from) : YT_RULE.from,
      to: HHMM.test(String(x.to)) ? String(x.to) : YT_RULE.to,
    };
  }
  return { enabled: r.enabled === true, privacy: r.privacy === "public" || r.privacy === "unlisted" ? r.privacy : "private", channels,
    ...(r.last_run ? { last_run: r.last_run } : {}), ...(r.last_note ? { last_note: r.last_note } : {}),
    ...(typeof r.packs_day === "string" ? { packs_day: r.packs_day, packs_today: Number(r.packs_today ?? 0) || 0 } : {}) };
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Whether a channel may upload now: inside its local window, under today's count, and evenly spaced
 *  (window / per_day) after its last upload — so 3/day become ~3 uploads spread over the day, not a burst. */
export function ytDue(rule: YtChannelRule, localMinutes: number, uploadsToday: number, lastUploadMs: number | null, nowMs: number): boolean {
  if (!rule.enabled || rule.per_day <= 0 || uploadsToday >= rule.per_day) return false;
  const a = mins(rule.from), b = mins(rule.to);
  const inside = a <= b ? localMinutes >= a && localMinutes < b : localMinutes >= a || localMinutes < b;
  if (!inside) return false;
  const span = (a <= b ? b - a : 1440 - a + b) || 1440;
  const gap = Math.floor(span / rule.per_day) * 60_000;
  return lastUploadMs == null || nowMs - lastUploadMs >= gap * 0.9;
}

/** TikTok caption (hook line, "🎮 streamer", hashtags) → Shorts title/description/tags. #Shorts helps classification. */
export function shortsMeta(caption: string): { title: string; description: string; tags: string[] } {
  const lines = caption.split("\n").map((l) => l.trim()).filter(Boolean);
  const title = (lines[0] ?? "Момент со стрима").replace(/#\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 95) || "Момент со стрима";
  const tags = [...new Set((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.slice(1)))].slice(0, 15);
  const body = caption.includes("#Shorts") ? caption : `${caption}\n#Shorts`;
  return { title, description: body.slice(0, 4900), tags };
}
