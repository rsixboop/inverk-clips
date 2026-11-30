// Pure normalization of the AI dialogue verdict; clamps the span to the transcript and 8–60 s.
export type SpeechVerdict = { keep: boolean; score: number; start: number; end: number; reason: string; setup: string; payoff: string };
import { rating01, SPEECH_MIN_RATING } from "./moment";
// Score is 0..1 (model rates 1-10 on the shared rubric in moment.ts). 0.65 produced ~80 clips/day; 0.8 on the old loose
// prompt still let routine through (owner 2026-11-30), so the bar is now 8/10 on a strict, anchored rubric.
export const SPEECH_MIN_SCORE = SPEECH_MIN_RATING / 10;
export function normalizeSpeechJudge(raw: any, lines: { t: number }[]): SpeechVerdict {
  const lo = lines.length ? lines[0]!.t : 0, hi = lines.length ? lines[lines.length - 1]!.t + 5 : 0;
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  let start = Math.min(Math.max(num(raw?.start, lo), lo), hi), end = Math.min(Math.max(num(raw?.end, hi), start), hi);
  if (end - start > 60) end = start + 60;
  const score = rating01(raw?.score);
  const s = (v: unknown) => String(v ?? "").slice(0, 200);
  const keep = raw?.keep === true && score >= SPEECH_MIN_SCORE && end - start >= 8;
  return { keep, score, start, end, reason: s(raw?.reason) || (keep ? "" : "рутина"), setup: s(raw?.setup), payoff: s(raw?.payoff) };
}
