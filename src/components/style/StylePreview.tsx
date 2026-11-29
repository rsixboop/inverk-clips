// Live 9:16 preview of a packaged clip: a real frame cropped exactly like the VPS render (webcam 1080×700 over
// game 1080×1220, or blurred background + square game), with title / badge / captions drawn in CSS using the same
// geometry and font metrics as the ASS overlay. Elements can be dragged vertically.
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { ASS_TO_CSS_EM, badgeGeometry, titleFontSize } from "@/lib/pack-captions";
import { PACK_CAM_H, type PackStyle } from "@/lib/pack-style";
import type { StyleSample } from "@/lib/style.functions";

const FONT_FACES = `
@font-face { font-family: "Inverk Montserrat Black"; src: url("/fonts/InverkMontserrat-Black.ttf") format("truetype"); font-display: block; }
@font-face { font-family: "Inverk Montserrat ExtraBold"; src: url("/fonts/InverkMontserrat-ExtraBold.ttf") format("truetype"); font-display: block; }`;

export type DragTarget = "title" | "badge" | "captions";
type Box = [number, number, number, number];

/** CSS background that shows `box` (normalized in the 16:9 band of a vertical analysis frame) covering tw×th at focus fx. */
function cropStyle(img: { w: number; h: number }, box: Box, tw: number, th: number, fx: number, k: number): CSSProperties {
  const bandH = img.w * 9 / 16, bandTop = (img.h - bandH) / 2;
  const X = box[0] * img.w, Y = bandTop + box[1] * bandH, W = box[2] * img.w, H = box[3] * bandH;
  const s = Math.max(tw / W, th / H);
  return {
    backgroundSize: `${img.w * s * k}px ${img.h * s * k}px`,
    backgroundPosition: `${-(X * s + (W * s - tw) * fx) * k}px ${-(Y * s + (H * s - th) / 2) * k}px`,
    backgroundRepeat: "no-repeat",
  };
}

function GlitchLogo({ h, fill }: { h: number; fill: string }) {
  return (
    <svg viewBox="0 0 2400 2800" height={h} width={(h * 2400) / 2800} style={{ display: "block" }} aria-hidden>
      <path fill="#fff" d="M500 0 0 500v1800h600v500l500-500h400l900-900V0z" />
      <path fill={fill} d="M2200 200v1100l-400 400h-400l-350 350v-350H600V200z" />
      <path fill="#fff" d="M1150 550h200v600h-200zM1700 550h200v600h-200z" />
    </svg>
  );
}

export function StylePreview({ sample, style, title, width, brandFont, onDrag, guides = true }: {
  sample: StyleSample | null; style: PackStyle; title: string[]; width: number; brandFont: boolean;
  onDrag?: ((t: DragTarget, y: number) => void) | undefined; guides?: boolean | undefined;
}) {
  const k = width / 1080, H = 1920 * k;
  const [img, setImg] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    setImg(null); if (!sample?.frame) return;
    const i = new Image(); i.onload = () => setImg({ w: i.naturalWidth, h: i.naturalHeight }); i.src = sample.frame;
  }, [sample?.frame]);
  const cam = Boolean(sample?.cam);
  const titleFont = brandFont ? "'Inverk Montserrat Black'" : "'DejaVu Sans', sans-serif";
  const textFont = brandFont ? "'Inverk Montserrat ExtraBold'" : "'DejaVu Sans', sans-serif";
  const em = brandFont ? ASS_TO_CSS_EM : 0.86;

  // Positions: the webcam layout follows the style; the no-webcam layout keeps fixed slots (like the render).
  const ty = cam ? style.title.y : 190, by = cam ? style.badge.y : 320, cy = cam ? style.captions.y : 1560;
  const fsT = titleFontSize(title, style.title.size, brandFont);
  const badgeText = sample?.badge ?? "twitch.tv/streamer";
  const bg = badgeGeometry(badgeText, style.badge.size);
  const words = (sample?.words.length ? sample.words : ["ну", "вот", "это"]).slice(0, style.captions.maxWords);

  const drag = useRef<{ t: DragTarget; y0: number; v0: number } | null>(null);
  const start = (t: DragTarget, v: number) => (e: RPointerEvent) => {
    if (!onDrag || !cam) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { t, y0: e.clientY, v0: v };
  };
  const move = (e: RPointerEvent) => { const d = drag.current; if (d && onDrag) onDrag(d.t, Math.round(d.v0 + (e.clientY - d.y0) / k)); };
  const end = () => { drag.current = null; };
  const grab = onDrag && cam ? "cursor-ns-resize" : "";

  const outline = (o: number) => ({ WebkitTextStroke: `${(o * 2 * k).toFixed(2)}px #000`, paintOrder: "stroke fill" } as CSSProperties);
  const shadow = (s: number) => (s ? `${(s * k).toFixed(2)}px ${(s * k).toFixed(2)}px 0 rgba(0,0,0,.6)` : "none");

  return (
    <div className="relative overflow-hidden rounded-xl bg-black select-none" style={{ width, height: H }} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <style>{FONT_FACES}</style>
      {img && sample?.frame && (cam ? (
        <>
          <div className="absolute left-0 top-0" style={{ width, height: PACK_CAM_H * k, backgroundImage: `url(${sample.frame})`, ...cropStyle(img, sample.cam!, 1080, PACK_CAM_H, 0.5, k) }} />
          <div className="absolute left-0" style={{ top: PACK_CAM_H * k, width, height: (1920 - PACK_CAM_H) * k, backgroundImage: `url(${sample.frame})`, ...cropStyle(img, sample.game, 1080, 1920 - PACK_CAM_H, sample.fx, k) }} />
        </>
      ) : (
        <>
          <div className="absolute inset-0 scale-110 blur-md brightness-[.85]" style={{ backgroundImage: `url(${sample.frame})`, ...cropStyle(img, [0, 0, 1, 1], 1080, 1920, 0.5, k) }} />
          <div className="absolute left-0" style={{ top: 420 * k, width, height: 1080 * k, backgroundImage: `url(${sample.frame})`, ...cropStyle(img, sample.game, 1080, 1080, sample.fx, k) }} />
        </>
      ))}
      {!sample && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-white/60">Нет упакованных клипов для превью — оно появится после первой упаковки.</div>}

      {guides && (
        <>
          {cam && <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-white/30" style={{ top: PACK_CAM_H * k }} />}
          {/* TikTok overlays its caption/buttons here: keep important text out of these zones. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-red-500/10 ring-1 ring-inset ring-red-400/30" style={{ height: 300 * k }}>
            <span className="absolute left-1 top-0.5 text-[9px] text-red-200/80">зона подписи TikTok</span>
          </div>
          <div className="pointer-events-none absolute right-0 bg-red-500/10 ring-1 ring-inset ring-red-400/30" style={{ top: 900 * k, height: 720 * k, width: 150 * k }} />
        </>
      )}

      {style.badge.show && (
        <div className={`absolute ${grab}`} onPointerDown={start("badge", style.badge.y)}
          style={{ left: bg.x0 * k, top: by * k, width: bg.w * k, height: bg.h * k, borderRadius: (bg.h / 2) * k, background: style.badge.color,
            boxShadow: `0 0 0 ${3 * k}px rgba(0,0,0,.18) inset, ${4 * k}px ${4 * k}px 0 rgba(0,0,0,.5)`, touchAction: "none" }}>
          <div className="absolute" style={{ left: bg.padL * k, top: ((bg.h - bg.logoH) / 2) * k }}><GlitchLogo h={bg.logoH * k} fill={style.badge.color} /></div>
          <div className="absolute whitespace-nowrap text-white" style={{ left: (bg.padL + bg.icon + bg.gap) * k, top: 0, height: bg.h * k, lineHeight: `${bg.h * k}px`, fontFamily: textFont, fontSize: bg.fs * em * k }}>{badgeText}</div>
        </div>
      )}

      {style.title.show && title.length > 0 && (
        <div className={`absolute inset-x-0 text-center ${grab}`} onPointerDown={start("title", style.title.y)}
          style={{ top: ty * k, fontFamily: titleFont, fontSize: fsT * em * k, lineHeight: `${fsT * k}px`, textShadow: shadow(style.title.shadow), touchAction: "none", whiteSpace: "pre" }}>
          {title.slice(0, 2).map((l, i) => <div key={i} style={{ color: i === 1 ? style.title.color2 : style.title.color1, ...outline(style.title.outline) }}>{l}</div>)}
        </div>
      )}

      {style.captions.show && (
        <div className={`absolute inset-x-0 text-center ${grab}`} onPointerDown={start("captions", style.captions.y)}
          style={{ top: cy * k, fontFamily: textFont, fontSize: style.captions.size * em * k, lineHeight: `${style.captions.size * k}px`, textShadow: shadow(3), touchAction: "none", whiteSpace: "pre" }}>
          {words.map((w, i) => (
            <span key={i} style={{ color: i === Math.min(1, words.length - 1) ? style.captions.highlight : style.captions.color, display: "inline-block",
              transform: i === Math.min(1, words.length - 1) ? "scale(1.08)" : undefined, margin: `0 ${style.captions.size * 0.12 * k}px`, ...outline(6) }}>{w}</span>
          ))}
        </div>
      )}
    </div>
  );
}
