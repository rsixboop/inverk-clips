// Pure rules for autoposting: per-account settings, posting slots in the owner's time zone, clip ranking.
// Kept pure so slot math (DST included) and selection are unit-tested.

export const AUTOPOST_TZ = "Europe/Oslo";
export type AccountRule = {
  enabled: boolean;
  categories: string[];          // owner category ids this account posts ([] = any category)
  monitors: string[];            // optional streamer filter: live_monitors ids ([] = any streamer)
  times: string[];               // "HH:MM" local posting slots per day (mode schedule/draft)
  mode: "queue" | "schedule" | "draft"; // queue = Buffer's own posting slots; schedule = our slots; draft = owner confirms in Buffer
  per_day: number;               // queue mode: posts handed to Buffer per local day
  queue_max: number;             // queue mode: never keep more than this many waiting in the Buffer queue
  hashtags: string;              // always appended, e.g. "#gta6 #стрим"
};
export type AutopostSettings = { enabled: boolean; accounts: Record<string, AccountRule>; max_auto_packs_per_day: number; last_run?: string | undefined; last_note?: string | undefined; packs_day?: string | undefined; packs_today?: number | undefined };
export const AUTOPOST_DEFAULTS: AutopostSettings = { enabled: false, accounts: {}, max_auto_packs_per_day: 12 };
export const DEFAULT_RULE: AccountRule = { enabled: false, categories: [], monitors: [], times: ["13:00", "18:00", "21:30"], mode: "queue", per_day: 2, queue_max: 4, hashtags: "" };

/** Queue mode pacing: how many posts may be handed to Buffer now. */
export function queueAllowance(rule: Pick<AccountRule, "per_day" | "queue_max">, submittedToday: number, waitingInBuffer: number): number {
  return Math.max(0, Math.min(rule.per_day - submittedToday, rule.queue_max - waitingInBuffer));
}

export const validTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

/** UTC offset (minutes) of a time zone at a given instant, via Intl (handles DST). */
export function tzOffsetMinutes(at: Date, tz = AUTOPOST_TZ): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  const asUtc = Date.UTC(p["year"]!, p["month"]! - 1, p["day"]!, p["hour"]!, p["minute"]!, p["second"]!);
  return Math.round((asUtc - at.getTime()) / 60000);
}
/** Local wall-clock date (YYYY-MM-DD) + "HH:MM" in tz → UTC Date. */
export function zonedToUtc(ymd: string, hhmm: string, tz = AUTOPOST_TZ): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let off = tzOffsetMinutes(new Date(guess), tz);
  off = tzOffsetMinutes(new Date(guess - off * 60000), tz); // re-evaluate at the corrected instant (DST edges)
  return new Date(guess - off * 60000);
}
export function localYmd(at: Date, tz = AUTOPOST_TZ) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Posting slots strictly after now+lead and within the horizon, earliest first. */
export function upcomingSlots(times: string[], now: Date, horizonMs = 24 * 3600_000, leadMs = 15 * 60_000, tz = AUTOPOST_TZ): Date[] {
  const out: Date[] = [];
  for (let day = 0; day < 3; day++) {
    const ymd = localYmd(new Date(now.getTime() + day * 86_400_000), tz);
    for (const t of times.filter(validTime)) {
      const at = zonedToUtc(ymd, t, tz);
      if (at.getTime() > now.getTime() + leadMs && at.getTime() <= now.getTime() + horizonMs) out.push(at);
    }
  }
  return [...new Map(out.map((d) => [d.getTime(), d])).values()].sort((a, b) => a.getTime() - b.getTime());
}

export type RawCandidate = { job_id: string; monitor_id: string; trigger: string | null; score: number | null; chatters: number | null; created_at: string };
/** Higher is better: judged speech moments by judge score, chat spikes by breadth; fresher clips win ties. */
export function rankScore(c: RawCandidate, now = Date.now()): number {
  const base = c.trigger === "speech" ? 40 + 60 * Math.min(1, Math.max(0, Number(c.score ?? 0)))
    : c.trigger === "vision" ? 55 : Math.min(100, Number(c.chatters ?? 0) * 1.5);
  const ageH = Math.max(0, (now - Date.parse(c.created_at)) / 3600_000);
  return base - Math.min(30, ageH * 0.5);
}

/** Owner feed rating: 👎 removes a clip (null), 👍 lifts it by 20 points — preferred, not guaranteed. */
export function ratedRank(rank: number, rating: 1 | -1 | undefined): number | null {
  return rating === -1 ? null : rank + (rating === 1 ? 20 : 0);
}

/** Caption: AI hook (trimmed), streamer credit, account hashtags; TikTok limit 2200, kept short for the feed. */
export function composeCaption(hook: string, channel: string | null, hashtags: string, aiTags: string[] = []): string {
  const clean = hook.replace(/\s+/g, " ").trim().slice(0, 150);
  const tags = [...new Set([...hashtags.split(/\s+/), ...aiTags].map((t) => t.trim()).filter((t) => /^#[\p{L}\p{N}_]{2,30}$/u.test(t)))].slice(0, 8);
  return [clean, channel ? `🎮 ${channel}` : "", tags.join(" ")].filter(Boolean).join("\n").slice(0, 2200);
}

/** A clip fits an account when it matches its categories (if any) and streamers (if any); at least one filter must be set. */
export function fitsAccount(rule: Pick<AccountRule, "categories" | "monitors">, clip: { category: string | null; monitor_id: string }): boolean {
  if (!rule.categories.length && !rule.monitors.length) return false;
  if (rule.categories.length && (!clip.category || !rule.categories.includes(clip.category))) return false;
  if (rule.monitors.length && !rule.monitors.includes(clip.monitor_id)) return false;
  return true;
}
