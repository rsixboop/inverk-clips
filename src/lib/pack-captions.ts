// Pure: word timings → ASS subtitles for 1080×1920 packed clips (short chunks, active word highlighted).
// Burned in on the VPS with ffmpeg/libass; kept pure so timing and escaping are unit-tested.

export type Word = { word: string; start: number; end?: number | undefined };
export type CaptionStyle = { y: number; fontSize: number; maxWords: number; maxChars: number };
export const DEFAULT_STYLE: CaptionStyle = { y: 720, fontSize: 66, maxWords: 3, maxChars: 20 };

/** Accepts clip_analysis words ({word,start,end}) or fal Whisper chunks ({text,timestamp:[s,e]}). */
export function normalizeWords(raw: unknown): Word[] {
  if (!Array.isArray(raw)) return [];
  const out: Word[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const text = String(r?.["word"] ?? r?.["text"] ?? "").trim();
    const ts = Array.isArray(r?.["timestamp"]) ? (r["timestamp"] as unknown[]) : null;
    const start = Number(ts ? ts[0] : r?.["start"]);
    const endRaw = ts ? ts[1] : r?.["end"];
    const end = endRaw == null ? undefined : Number(endRaw);
    if (!text || !Number.isFinite(start) || start < 0) continue;
    out.push({ word: text, start, end: end !== undefined && Number.isFinite(end) && end > start ? end : undefined });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Group words into on-screen chunks: ≤maxWords, ≤maxChars, break on pauses and sentence ends. */
export function chunkWords(words: Word[], style: CaptionStyle = DEFAULT_STYLE): Word[][] {
  const chunks: Word[][] = []; let cur: Word[] = [];
  const len = (c: Word[]) => c.map((w) => w.word).join(" ").length;
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const pause = prev ? w.start - (prev.end ?? prev.start + 0.3) > 0.6 : false;
    const sentence = prev ? /[.!?…]$/.test(prev.word) : false;
    if (cur.length && (cur.length >= style.maxWords || len([...cur, w]) > style.maxChars || pause || sentence)) { chunks.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export function assTime(s: number) {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), sec = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}
/** ASS override braces and backslashes in speech text must not become tags. */
export const assEscape = (t: string) => t.replace(/\\/g, "＼").replace(/[{}]/g, "").replace(/\n/g, " ");

/** Persistent overlays: hook title on the webcam/game seam and the streamer's channel badge (credit). */
export type AssExtras = { title?: string[] | undefined; titleY?: number | undefined; badge?: string | undefined; badgeY?: number | undefined };

/** Normalizes an AI hook into ≤2 short upper-case lines that fit 1080 px at the title size. */
export function titleLines(raw: unknown, maxChars = 22): string[] {
  const parts = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x ?? "")).join("\n")
    .replace(/[#@]\S+/g, "").replace(/[^\p{L}\p{N}\s!?.,:%+\-—"«»]/gu, "").split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  // Keep the writer's own line break when both lines already fit.
  if (parts.length >= 1 && parts.length <= 2 && parts.every((l) => l.length <= maxChars)) return parts.map((l) => l.toUpperCase());
  const words = parts.join(" ").toUpperCase().split(" ").filter(Boolean);
  const lines: string[] = []; let cur = "";
  for (const w of words) {
    if (!cur) cur = w; else if ((cur + " " + w).length <= maxChars) cur += " " + w; else { lines.push(cur); cur = w; }
    if (lines.length === 2) break;
  }
  if (cur && lines.length < 2) lines.push(cur);
  return lines.map((l) => l.slice(0, maxChars + 6));
}

/** One Dialogue event per word: the chunk stays on screen, the spoken word is yellow. */
export function buildAss(words: Word[], style: CaptionStyle = DEFAULT_STYLE, clipEnd?: number, extras: AssExtras = {}): string {
  const chunks = chunkWords(words, style);
  const ev: string[] = [];
  chunks.forEach((c, ci) => {
    const nextStart = chunks[ci + 1]?.[0]?.start;
    const last = c[c.length - 1]!;
    let chunkEnd = (last.end ?? last.start + 0.4) + 0.25;
    if (nextStart !== undefined) chunkEnd = Math.min(chunkEnd, nextStart);
    if (clipEnd !== undefined) chunkEnd = Math.min(chunkEnd, clipEnd);
    c.forEach((w, i) => {
      const s = w.start; const e = i + 1 < c.length ? c[i + 1]!.start : chunkEnd;
      if (e - s < 0.04) return;
      const text = c.map((x, k) => (k === i ? `{\\c&H00E6FF&}${assEscape(x.word)}{\\c&HFFFFFF&}` : assEscape(x.word))).join(" ");
      ev.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Cap,,0,0,0,,{\\pos(540,${style.y})}${text}`);
    });
  });
  const end = assTime(Math.max(1, clipEnd ?? (words.length ? (words[words.length - 1]!.end ?? words[words.length - 1]!.start) + 2 : 90)));
  const title = (extras.title ?? []).filter(Boolean).slice(0, 2);
  // No auto-wrap (\q2); the size shrinks for long lines so each line stays on one row within ~980 px.
  const fs = Math.max(48, Math.min(80, Math.floor(980 / (Math.max(...title.map((t) => t.length), 1) * 0.72))));
  if (title.length) ev.unshift(`Dialogue: 1,${assTime(0)},${end},Title,,0,0,0,,{\\q2\\fs${fs}\\pos(540,${extras.titleY ?? 630})}${title.map(assEscape).join("\\N")}`);
  if (extras.badge) ev.unshift(`Dialogue: 2,${assTime(0)},${end},Badge,,0,0,0,,{\\pos(540,${extras.badgeY ?? 560})}${assEscape(extras.badge)}`);
  return [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,DejaVu Sans,${style.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,8,60,60,0,1`,
    // Title: big white bold with a heavy black outline, centred on the seam (top-centre anchor, 2 lines).
    "Style: Title,DejaVu Sans,78,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,8,3,8,40,40,0,1",
    // Badge: opaque Twitch-purple box (BorderStyle 3 paints the box in OutlineColour), white text.
    "Style: Badge,DejaVu Sans,38,&H00FFFFFF,&H00FFFFFF,&H00FF4691,&H00000000,-1,0,0,0,100,100,0,0,3,10,0,8,40,40,0,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...ev, "",
  ].join("\n");
}

/** Layout boxes are normalized (x,y,w,h in 0..1) inside the 16:9 stream frame. */
export type Box = [number, number, number, number];
export type PackLayout = { cam: Box | null; game: Box };

/**
 * The model sees a whole vertical clip frame (1080×1920 with the 16:9 frame centered on a blurred band) and answers
 * [ymin,xmin,ymax,xmax] in 0..1000 of that image; convert to the 16:9 frame and validate.
 */
export function boxFromVertical(b: unknown): Box | null {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => Number.isFinite(Number(n)))) return null;
  const [ymin, xmin, ymax, xmax] = b.map(Number) as [number, number, number, number];
  const bandH = (1080 * 9 / 16) / 1920; // 16:9 frame scaled to 1080 wide = 607.5 px of 1920
  const bandTop = (1 - bandH) / 2;
  const y0 = (ymin / 1000 - bandTop) / bandH, y1 = (ymax / 1000 - bandTop) / bandH;
  const x0 = xmin / 1000, x1 = xmax / 1000;
  return clampBox([x0, y0, x1 - x0, y1 - y0]);
}
export function clampBox([x, y, w, h]: Box): Box | null {
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(1, x + w), y1 = Math.min(1, y + h);
  if (x1 - x0 < 0.03 || y1 - y0 < 0.03) return null;
  return [round(x0), round(y0), round(x1 - x0), round(y1 - y0)];
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/** A webcam must be a plausible inset: not the whole frame, not a speck. */
export function validLayout(cam: Box | null, game: Box | null): PackLayout {
  const area = (b: Box) => b[2] * b[3];
  const okCam = cam && area(cam) >= 0.01 && area(cam) <= 0.45 ? cam : null;
  const okGame = game && area(game) >= 0.25 ? game : ([0, 0, 1, 1] as Box);
  return { cam: okCam, game: okGame };
}

/**
 * Horizontal focus (0 = keep left, 1 = keep right) of the 1080×1220 cover-crop inside the game box. Starts centred
 * (the action is usually in the middle) and moves only as far as needed to keep the webcam inset out of the crop.
 * The old rule jumped to the far edge, which framed side panels/chat instead of the game.
 */
export function gameFocus(cam: Box | null, game: Box, outAspect = 1080 / 1220): number {
  if (!cam) return 0.5;
  const aspect = (game[2] * 16) / Math.max(0.001, game[3] * 9); // game box in source pixels (16:9 frame)
  const wf = Math.min(1, outAspect / Math.max(0.01, aspect));   // crop width as a fraction of the game width
  if (wf >= 0.999) return 0.5;
  const c0 = (cam[0] - game[0]) / game[2], c1 = (cam[0] + cam[2] - game[0]) / game[2];
  const vOverlap = cam[1] < game[1] + game[3] && cam[1] + cam[3] > game[1];
  let x0 = 0.5 - wf / 2;
  if (vOverlap && c1 > x0 && c0 < x0 + wf) {
    const shifted = (c0 + c1) / 2 >= 0.5 ? c0 - wf : c1;
    // Only move when the webcam can actually be cleared and the move is not to the very edge for a central webcam.
    if (shifted >= -0.001 && shifted <= 1 - wf + 0.001) x0 = shifted;
  }
  x0 = Math.min(1 - wf, Math.max(0, x0));
  return Math.round((x0 / (1 - wf)) * 1000) / 1000;
}

/** Contact sheet uploaded next to a packed MP4 by agent 1.7+ (48 frames, 6×8 grid) for the content-safety check. */
export function sheetPath(outPath: string): string { return outPath.replace(/\.mp4$/, "") + ".sheet.jpg"; }
