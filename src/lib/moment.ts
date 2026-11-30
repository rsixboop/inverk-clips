// Shared quality bar for live moments (owner 2026-11-30: "fewer, better clips"). One rubric for the speech judge and the
// chat-spike moment judge, so a "score" means the same thing everywhere: would a stranger scrolling TikTok watch it to the end?
import type { Scene } from "./live-scene";

export const MOMENT_RUBRIC = `Score the moment 1-10 as a STANDALONE short vertical clip (TikTok/Shorts) for a viewer who has never seen this streamer:
10 = viral: instant hook, crystal-clear payoff, people would share it.
8-9 = strong: a clear funny / shocking / emotional / skillful beat that lands WITHOUT any prior context.
6-7 = decent but forgettable, or needs some context, or the payoff is weak.
4-5 = only interesting to existing fans.
1-3 = routine.
Criteria: HOOK (something already interesting in the first 3 seconds), SELF-CONTAINED (understandable without earlier stream events or inside jokes), PAYOFF (a clear punchline, reaction or outcome), ENERGY (visible or audible emotion, action).
Penalise: long backstory needed, calm commentary, reading chat/donations/ads, menus/loading/maps, a quiet talking head, inside jokes, chat spamming while nothing visible happens.
Be strict and use the whole scale: most stream moments are 3-6. Only 8+ is worth posting.`;

/** Speech clips: the transcript is strong evidence, so the bar is high. */
export const SPEECH_MIN_RATING = 8;
/** Chat spikes: chat already proves a crowd reaction; frames + chat text are thinner evidence. */
export const MOMENT_MIN_RATING = 7;

/** Model score → 0..1. The rubric is 1-10 (so 1 = worst, never "100%"); values below 1 are legacy 0..1 scores. */
export function rating01(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return Math.min(1, Math.max(0, n >= 1 ? n / 10 : n));
}

export type MomentVerdict = { keep: boolean; rating: number; reason: string; scenes: Scene[] };

const ACT = new Set(["gameplay", "menu", "chatting", "unknown"]);
/** Pure normalization of the chat-spike moment judge. `scenes` keeps the old per-frame shape for recorder decide(). */
export function normalizeMoment(raw: any, frames: number): MomentVerdict {
  const rating = Math.round(rating01(raw?.rating ?? raw?.score) * 100) / 10; // 0..10, one decimal
  const fr = Array.isArray(raw?.frames) ? raw.frames : [];
  const scenes: Scene[] = Array.from({ length: frames }, (_, i) => {
    const f = fr[i] ?? {};
    const activity = ACT.has(f.activity) ? f.activity : "unknown";
    const conf = typeof f.confidence === "number" && Number.isFinite(f.confidence) ? Math.min(1, Math.max(0, f.confidence)) : 0;
    return { game: typeof f.game === "string" && f.game.trim() ? f.game.trim().slice(0, 80) : null, activity, confidence: conf, note: String(f.note ?? "").slice(0, 120) } as Scene;
  });
  const reason = String(raw?.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return { keep: rating >= MOMENT_MIN_RATING, rating, reason: reason || (rating >= MOMENT_MIN_RATING ? "сильный момент" : "слабый момент"), scenes };
}

/** A compact sample of what chat wrote right at the spike (stored on the highlight, read by the moment judge). */
export function chatSample(events: { ts: number; text?: string | undefined }[], peak: number, max = 30): string {
  const seen = new Set<string>(); const out: string[] = [];
  for (const e of events) {
    if (e.ts < peak - 5_000 || e.ts > peak + 20_000 || !e.text) continue;
    const t = e.text.replace(/\s+/g, " ").trim().slice(0, 60);
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k); out.push(t);
    if (out.length >= max) break;
  }
  return out.length ? `чат: ${out.join(" | ")}`.slice(0, 290) : "";
}
export const CHAT_SAMPLE_PREFIX = "чат: ";

/** Chat floods with greetings in the first minutes of a stream, and the recorder has no buffer yet then (those spikes
 *  were most of the remaining "Нет записи до этого момента" losses after recorder 2.7). Such windows are not moments. */
export const STREAM_WARMUP_MS = 3 * 60_000;
export function inStreamWarmup(windowStart: number, streamStartedAt: string | null): boolean {
  const s = streamStartedAt ? Date.parse(streamStartedAt) : NaN;
  return Number.isFinite(s) && windowStart >= s - 60_000 && windowStart < s + STREAM_WARMUP_MS;
}
