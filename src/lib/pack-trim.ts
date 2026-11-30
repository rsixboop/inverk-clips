// Pure: where a packaged clip should start/end so viewers get to the action fast without losing the setup.
// The AI proposes a start/end from the timestamped transcript and the chat peak; these rules keep it safe:
// never start later than 3 s before the peak, never shorter than MIN_LEN, cut inside silence (not mid-word),
// and skip dead air before the first word. Speech clips (already cut setup→payoff by the judge) only lose dead air.
import type { Word } from "./pack-captions";

export const MIN_LEN = 12, PEAK_LEAD = 3, PEAK_TAIL = 4, NO_TRIM_UNDER = 1.5;
export type Trim = { start: number; end: number | null };

export function clampTrim(a: { proposed: { start?: number | null; end?: number | null } | null; peak: number | null; duration: number; words: Word[] }): Trim {
  const d = Math.max(0, a.duration);
  const words = a.words.filter((w) => Number.isFinite(w.start) && w.start < d).sort((x, y) => x.start - y.start);
  const first = words[0]?.start;
  // Latest allowed start: keep the run-up to the peak and at least MIN_LEN of video.
  const maxStart = Math.max(0, Math.min(d - MIN_LEN, a.peak != null ? a.peak - PEAK_LEAD : d * 0.4));
  let start = Math.max(Number(a.proposed?.start ?? 0) || 0, first != null && first > NO_TRIM_UNDER ? first - 0.6 : 0);
  // Never cut a word in half: move back to just before the word that is playing at `start`.
  const playing = words.find((w) => w.start < start && (w.end ?? w.start + 0.4) > start);
  if (playing) start = playing.start - 0.2;
  start = Math.min(Math.max(0, start), maxStart);
  if (start < NO_TRIM_UNDER) start = 0;
  start = Math.round(start * 10) / 10;

  let end: number | null = a.proposed?.end != null && Number.isFinite(Number(a.proposed.end)) ? Number(a.proposed.end) : null;
  if (end == null && words.length) {
    // Long silent tail after the last word: end 2 s after it.
    const last = Math.max(...words.map((w) => w.end ?? w.start + 0.4));
    if (d - last > 4) end = last + 2;
  }
  if (end != null) {
    const cut = words.find((w) => w.start < end! && (w.end ?? w.start + 0.4) > end!); // don't end mid-word
    if (cut) end = (cut.end ?? cut.start + 0.4) + 0.2;
    end = Math.max(end, start + MIN_LEN, a.peak != null ? a.peak + PEAK_TAIL : 0);
    end = end >= d - 1 ? null : Math.round(end * 10) / 10;
  }
  return { start, end };
}

/** Words re-timed for the trimmed clip (dropping the ones cut away). */
export function shiftWords(words: Word[], t: Trim): Word[] {
  return words.filter((w) => w.start >= t.start - 0.05 && (t.end == null || w.start < t.end))
    .map((w) => ({ word: w.word, start: Math.max(0, w.start - t.start), end: w.end != null ? Math.max(0, w.end - t.start) : undefined }));
}

/** Seconds from the cut's start to the chat peak, from the recorder's padding (speech 2 s, others PRE 20 s). */
export function peakOffset(h: { trigger?: string | null; start_at: string; peak_at?: string | null }): number | null {
  if (!h.peak_at) return null;
  const pad = h.trigger === "speech" ? 2 : 20;
  const v = (Date.parse(h.peak_at) - Date.parse(h.start_at)) / 1000 + pad;
  return Number.isFinite(v) && v >= 0 ? v : null;
}
