// Posting calendar (owner 2026-12-01): every TikTok post (Buffer queue + published) and every YouTube upload on one
// timeline, plus the YouTube uploads the pacing rule still plans. Pure so the page and tests share it.
import type { YtChannelRule } from "./youtube";

export type CalItem = {
  id: string; platform: "tiktok" | "youtube"; account: string; at: string; title: string;
  status: "scheduled" | "sent" | "gone" | "error" | "uploaded" | "private" | "public" | "planned";
  link: string | null; views: number | null; note?: string | undefined;
};

type BufPost = { id: string; channel: string; status: string; due_at: string | null; sent_at: string | null; text: string; link: string | null; views: number; gone: boolean; error: string | null };
type YtUpload = { id: string; channel: string; at: string; title: string; url: string | null; privacy: string | null; views: number | null; state: string };

export function buildCalendar(a: {
  posts: BufPost[]; tiktokNames: Record<string, string>; uploads: YtUpload[]; ytNames: Record<string, string>;
  ytRules: Record<string, YtChannelRule>; ytEnabled: boolean; from: number; to: number; now: number; tzOffsetMin: number;
  /** Best ready packages per YouTube channel, in pick order (preview of what the planned slots will take). */
  ytNext?: Record<string, { job_id: string; title: string }[]>;
}): CalItem[] {
  const out: CalItem[] = [];
  const inRange = (t: number) => t >= a.from && t < a.to;
  for (const p of a.posts) {
    const at = p.status === "sent" ? p.sent_at ?? p.due_at : p.due_at;
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t) || !inRange(t) || !["scheduled", "sent", "error"].includes(p.status)) continue;
    out.push({ id: `tt:${p.id}`, platform: "tiktok", account: a.tiktokNames[p.channel] ?? p.channel.slice(0, 6), at: new Date(t).toISOString(),
      title: p.text.split("\n")[0]!.slice(0, 120) || "Без подписи", status: p.gone ? "gone" : (p.status as CalItem["status"]), link: p.link, views: p.status === "sent" ? p.views : null, note: p.error ?? undefined });
  }
  for (const u of a.uploads) {
    const t = Date.parse(u.at);
    if (!inRange(t)) continue;
    out.push({ id: `yt:${u.id}`, platform: "youtube", account: a.ytNames[u.channel] ?? u.channel.slice(0, 8), at: u.at, title: u.title,
      status: u.privacy === "public" ? "public" : u.state === "uploaded" ? "private" : "scheduled", link: u.url, views: u.views });
  }
  if (a.ytEnabled) out.push(...ytPlanned(a));
  return out.sort((x, y) => x.at.localeCompare(y.at));
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Estimated future YouTube uploads: per channel and local day, per_day slots evenly spread in its window; slots
 *  already used today (uploads) and past slots are skipped. An estimate — the real upload happens on the next run. */
export function ytPlanned(a: { uploads: YtUpload[]; ytNames: Record<string, string>; ytRules: Record<string, YtChannelRule>; from: number; to: number; now: number; tzOffsetMin: number; ytNext?: Record<string, { job_id: string; title: string }[]> | undefined }): CalItem[] {
  const out: CalItem[] = []; const off = a.tzOffsetMin * 60_000; const DAY = 86_400_000;
  for (const [cid, r] of Object.entries(a.ytRules)) {
    if (!r.enabled || r.per_day <= 0 || !r.categories.length || !a.ytNames[cid]) continue;
    const start = mins(r.from), end = mins(r.to); const span = (end > start ? end - start : 1440 - start + end) || 1440;
    const gap = span / r.per_day;
    const mine = a.uploads.filter((u) => u.channel === cid).map((u) => Date.parse(u.at));
    const next = [...(a.ytNext?.[cid] ?? [])]; // assigned to the channel's planned slots in time order
    for (let d = Math.floor((Math.max(a.from, a.now) + off) / DAY) * DAY - off; d < a.to; d += DAY) {
      const done = mine.filter((t) => t >= d && t < d + DAY).length;
      let left = r.per_day - done;
      for (let k = 0; k < r.per_day && left > 0; k++) {
        const t = d + (start + k * gap) * 60_000;
        if (t <= a.now || t < a.from || t >= a.to) continue;
        if (mine.some((m) => Math.abs(m - t) < gap * 60_000 * 0.9)) continue;
        left--;
        const pick = next.shift();
        out.push({ id: `plan:${cid}:${t}`, platform: "youtube", account: a.ytNames[cid]!, at: new Date(t).toISOString(), status: "planned", link: null, views: null,
          title: pick?.title || (a.ytNext ? "Клипа пока нет — упакуется к этому времени" : "Лучший готовый клип категории"),
          note: pick ? "Предварительно: перед загрузкой клип ещё проходит проверки, порядок может измениться" : undefined });
      }
    }
  }
  return out;
}
