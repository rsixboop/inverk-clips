// Fragment guard: the recorder cuts [start - pre, end + post] from its rolling buffer; when buffered segments hold less
// media than their wall-clock span (stream stalls/reconnects), the MP4 comes out a few seconds long and makes no sense.
// Planned length mirrors recorder.py (speech pad 2+3 s, other triggers PRE 20 + POST 15 s).
export const MIN_CLIP_S = 10;
export const FRAGMENT_RATIO = 0.35;

export function plannedSeconds(trigger: string | null | undefined, windowS: number): number {
  return Math.max(0, windowS) + (trigger === "speech" ? 5 : 35);
}

/** True when the delivered clip is too short to stand on its own (or much shorter than what was cut). */
export function isFragment(actualS: number | null | undefined, trigger: string | null | undefined, windowS: number): boolean {
  if (actualS == null || !Number.isFinite(actualS)) return false; // unknown duration: never reject on a guess
  return actualS < Math.max(MIN_CLIP_S, FRAGMENT_RATIO * plannedSeconds(trigger, windowS));
}
