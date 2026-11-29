// Pure: word timings → ASS subtitles for 1080×1920 packed clips (short chunks, active word highlighted).
// Burned in on the VPS with ffmpeg/libass; kept pure so timing and escaping are unit-tested.
import { DEFAULT_PACK_STYLE, assColor, darker, type PackStyle } from "./pack-style";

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
export type AssExtras = {
  title?: string[] | undefined; titleY?: number | undefined; badge?: string | undefined; badgeY?: number | undefined;
  /** true when the VPS has the bundled Montserrat (agent 1.8 installs it); otherwise DejaVu Sans. */
  brandFont?: boolean | undefined;
  /** Owner style (colours, sizes, toggles); positions here are overridden by titleY/badgeY when given. */
  style?: PackStyle | undefined;
};
export const BRAND_FONT = { title: "Inverk Montserrat Black", text: "Inverk Montserrat ExtraBold" };

// Montserrat ExtraBold advance widths (1/100 em) for the badge pill: libass cannot size a rounded box to the text.
const BADGE_W: Record<string, number> = { a: 62, b: 69, c: 60, d: 69, e: 64, f: 40, g: 70, h: 69, i: 31, j: 32, k: 67, l: 31, m: 104, n: 69, o: 66, p: 69, q: 69, r: 44, s: 54, t: 44, u: 69, v: 62, w: 95, x: 61, y: 62, z: 55, "0": 68, "1": 40, "2": 59, "3": 60, "4": 70, "5": 60, "6": 64, "7": 63, "8": 66, "9": 64, ".": 28, _: 50, "/": 41, "-": 38 };
export function badgeTextWidth(text: string, fontSize: number): number {
  // libass sizes fonts by line height: Montserrat's em renders at ~0.6–0.66 of the ASS font size.
  return [...text.toLowerCase()].reduce((w, c) => w + (BADGE_W[c] ?? 66), 0) / 100 * fontSize * 0.645;
}

/** ASS vector path of a rounded rectangle (w×h, radius r) with its top-left at 0,0. */
function roundRect(w: number, h: number, r: number): string {
  const k = 0.5523 * r; const R = (n: number) => Math.round(n);
  return [`m ${R(r)} 0`, `l ${R(w - r)} 0`, `b ${R(w - r + k)} 0 ${R(w)} ${R(r - k)} ${R(w)} ${R(r)}`, `l ${R(w)} ${R(h - r)}`,
    `b ${R(w)} ${R(h - r + k)} ${R(w - r + k)} ${R(h)} ${R(w - r)} ${R(h)}`, `l ${R(r)} ${R(h)}`, `b ${R(r - k)} ${R(h)} 0 ${R(h - r + k)} 0 ${R(h - r)}`,
    `l 0 ${R(r)}`, `b 0 ${R(r - k)} ${R(r - k)} 0 ${R(r)} 0`].join(" ");
}
/** Twitch "glitch" logo (official geometry, 2400×2800 units) as ASS paths in \\p3 units (¼ px), scaled to `h` px tall. */
function glitchPaths(h: number): { outer: string; inner: string; eyes: string } {
  const k = (h / 2800) * 4;
  const P = (pts: number[][]) => "m " + pts.map(([x, y], i) => `${i === 1 ? "l " : ""}${Math.round(x! * k)} ${Math.round(y! * k)}`).join(" ");
  return {
    outer: P([[500, 0], [0, 500], [0, 2300], [600, 2300], [600, 2800], [1100, 2300], [1500, 2300], [2400, 1400], [2400, 0]]),
    inner: P([[2200, 200], [2200, 1300], [1800, 1700], [1400, 1700], [1050, 2050], [1050, 1700], [600, 1700], [600, 200]]),
    eyes: P([[1150, 550], [1350, 550], [1350, 1150], [1150, 1150]]) + " " + P([[1700, 550], [1900, 550], [1900, 1150], [1700, 1150]]),
  };
}

/** Badge = rounded Twitch-purple pill with the glitch logo and the channel address, centred at (540, y). Shapes use
 *  \\p3 (¼-px precision) so curves and the logo stay smooth after TikTok's re-encode. */
/** Badge pill geometry in 1080-px frame units — shared by the ASS render and the style builder preview. */
export function badgeGeometry(text: string, size = 54) {
  const k = size / 54;
  const fs = size, h = Math.round(86 * k), padL = Math.round(26 * k), icon = Math.round(44 * k), gap = Math.round(16 * k), padR = Math.round(34 * k), logoH = Math.round(50 * k);
  const w = Math.round(padL + icon + gap + badgeTextWidth(text, fs) + padR);
  return { fs, h, padL, icon, gap, padR, logoH, w, x0: Math.round(540 - w / 2) };
}
/** libass sizes text by OS/2 win ascent+descent (Montserrat: 1562/1000 em) → CSS font-size = ASS size × this. */
export const ASS_TO_CSS_EM = 1000 / 1562;
/** Auto-fit title size (same rule as the render). */
export function titleFontSize(lines: string[], max: number, brandFont: boolean): number {
  const per = brandFont ? 0.77 : 0.72;
  return Math.max(40, Math.min(max, Math.floor(980 / (Math.max(...lines.map((t) => t.length), 1) * per))));
}

function badgeEvents(text: string, y: number, end: string, font: string, size = 54, color = "#9146FF"): string[] {
  const { fs, h, padL, icon, gap, logoH, w, x0 } = badgeGeometry(text, size);
  const t0 = assTime(0), g = glitchPaths(logoH), iy = y + Math.round((h - logoH) / 2);
  const q = (path: string) => path.replace(/-?\d+/g, (n) => String(Number(n) * 4)); // px → \p3 units
  const fill = assColor(color), rim = assColor(darker(color));
  return [
    `Dialogue: 2,${t0},${end},Shape,,0,0,0,,{\\an7\\pos(${x0},${y})\\1c${fill}\\3c${rim}\\bord3\\shad4\\4c&H000000&\\4a&H80&\\p3}${q(roundRect(w, h, h / 2))}{\\p0}`,
    `Dialogue: 3,${t0},${end},Shape,,0,0,0,,{\\an7\\pos(${x0 + padL},${iy})\\1c&HFFFFFF&\\bord0\\shad0\\p3}${g.outer}{\\p0}`,
    `Dialogue: 4,${t0},${end},Shape,,0,0,0,,{\\an7\\pos(${x0 + padL},${iy})\\1c${fill}\\bord0\\shad0\\p3}${g.inner}{\\p0}`,
    `Dialogue: 5,${t0},${end},Shape,,0,0,0,,{\\an7\\pos(${x0 + padL},${iy})\\1c&HFFFFFF&\\bord0\\shad0\\p3}${g.eyes}{\\p0}`,
    `Dialogue: 5,${t0},${end},Badge,,0,0,0,,{\\an4\\fn${font}\\fs${fs}\\pos(${x0 + padL + icon + gap},${y + h / 2 + 1})}${assEscape(text)}`,
  ];
}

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

/** One Dialogue event per word: the chunk stays on screen, the spoken word is highlighted. */
export function buildAss(words: Word[], style: CaptionStyle = DEFAULT_STYLE, clipEnd?: number, extras: AssExtras = {}): string {
  const st = extras.style ?? DEFAULT_PACK_STYLE;
  const hi = assColor(st.captions.highlight), base = assColor(st.captions.color);
  const chunks = st.captions.show ? chunkWords(words, style) : [];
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
      const text = c.map((x, k) => (k === i ? `{\\c${hi}\\fscx108\\fscy108}${assEscape(x.word)}{\\c${base}\\fscx100\\fscy100}` : assEscape(x.word))).join(" ");
      ev.push(`Dialogue: 0,${assTime(s)},${assTime(e)},Cap,,0,0,0,,{\\pos(540,${style.y})}${text}`);
    });
  });
  const end = assTime(Math.max(1, clipEnd ?? (words.length ? (words[words.length - 1]!.end ?? words[words.length - 1]!.start) + 2 : 90)));
  const font = extras.brandFont ? BRAND_FONT : { title: "DejaVu Sans", text: "DejaVu Sans" };
  const title = st.title.show ? (extras.title ?? []).filter(Boolean).slice(0, 2) : [];
  // No auto-wrap (\q2); the size shrinks for long lines so each line stays on one row within ~980 px.
  const fs = titleFontSize(title, st.title.size, Boolean(extras.brandFont));
  // Line colours from the style; optional pop-in (70% → 108% → 100%) during the first 0.35 s.
  const pop = st.title.pop ? "\\fscx70\\fscy70\\t(0,220,\\fscx108\\fscy108)\\t(220,350,\\fscx100\\fscy100)" : "";
  const lines = title.map((t, i) => (i === 1 ? `{\\c${assColor(st.title.color2)}}${assEscape(t)}` : assEscape(t)));
  if (title.length) ev.unshift(`Dialogue: 1,${assTime(0)},${end},Title,,0,0,0,,{\\q2\\fs${fs}${pop}\\pos(540,${extras.titleY ?? st.title.y})}${lines.join("\\N")}`);
  if (extras.badge && st.badge.show) ev.unshift(...badgeEvents(extras.badge, extras.badgeY ?? st.badge.y, end, font.text, st.badge.size, st.badge.color));
  return [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // Captions: heavy text with a black outline and soft shadow; the spoken word takes the highlight colour and grows a little.
    `Style: Cap,${font.text},${style.fontSize},${assColor(st.captions.color).replace("&H", "&H00").replace(/&$/, "")},&H00FFFFFF,&H00000000,&H78000000,${extras.brandFont ? 0 : -1},0,0,0,100,100,0,0,1,6,3,8,60,60,0,1`,
    // Title: heavy font, style colours, outline/shadow from the style, centred top anchor (2 lines).
    `Style: Title,${font.title},80,${assColor(st.title.color1).replace("&H", "&H00").replace(/&$/, "")},&H00FFFFFF,&H00000000,&H64000000,${extras.brandFont ? 0 : -1},0,0,0,100,100,0,0,1,${st.title.outline},${st.title.shadow},8,40,40,0,1`,
    `Style: Badge,${font.text},36,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,${extras.brandFont ? 0 : -1},0,0,0,100,100,0,0,1,0,0,4,0,0,0,1`,
    "Style: Shape,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1", "",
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
