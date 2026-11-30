// Clip covers (owner 2026-11-30): a real frame instead of a black card, ideally the key moment.
// Packaged clips already have a 6×8 contact sheet (agent pack_sheet: fps = 48/duration, tiled in time order), so the
// cover is one tile of it: shown as a CSS sprite in the app and sent to TikTok as Buffer `thumbnailOffset` (ms).
export const SHEET_COLS = 6, SHEET_ROWS = 8, SHEET_TILES = SHEET_COLS * SHEET_ROWS;

/** Time (s) of tile i: ffmpeg's fps filter emits frame k at k / fps. */
export function tileTime(i: number, duration: number): number { return (Math.min(Math.max(Math.round(i), 0), SHEET_TILES - 1) * duration) / SHEET_TILES; }

export function tileForTime(t: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(t)) return Math.round(SHEET_TILES * 0.4);
  return Math.min(SHEET_TILES - 1, Math.max(0, Math.round((t * SHEET_TILES) / duration)));
}

/** TikTok rejects a cover at 0 or past the end, so keep it inside [0.5 s, end − 0.5 s]. */
export function thumbnailOffsetMs(i: number, duration: number): number | null {
  if (!(duration > 1)) return null;
  return Math.round(Math.min(Math.max(tileTime(i, duration), 0.5), duration - 0.5) * 1000);
}

/** CSS sprite position of tile i inside the sheet. */
export function tileStyle(i: number): { backgroundSize: string; backgroundPosition: string } {
  const k = Math.min(Math.max(Math.round(i), 0), SHEET_TILES - 1);
  const col = k % SHEET_COLS, row = Math.floor(k / SHEET_COLS);
  return { backgroundSize: `${SHEET_COLS * 100}% ${SHEET_ROWS * 100}%`, backgroundPosition: `${(col / (SHEET_COLS - 1)) * 100}% ${(row / (SHEET_ROWS - 1)) * 100}%` };
}

/** Safety model answers "cover" 1..48 (human numbering) → 0-based tile, or null. */
export function parseCover(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= SHEET_TILES ? n - 1 : null;
}

/** Nearest analysis frame to the peak (raw clips without a sheet). */
export function nearestFrame<T extends { second?: number }>(frames: T[], t: number | null): T | null {
  if (!frames.length) return null;
  if (t == null) return frames[Math.floor(frames.length / 2)] ?? null;
  return frames.reduce((a, b) => (Math.abs(Number(b.second ?? 0) - t) < Math.abs(Number(a.second ?? 0) - t) ? b : a));
}

/** The cover tile belongs to the sheet that existed when the verdict was made; a later re-render invalidates it. */
export function coverFresh<V extends { at: string; cover?: number | null | undefined }>(v: V | null | undefined, finishedAt: string | null): v is V & { cover: number } {
  return typeof v?.cover === "number" && (!finishedAt || Date.parse(v.at) >= Date.parse(finishedAt));
}
