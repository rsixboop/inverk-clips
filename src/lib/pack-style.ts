// Pure: owner-editable look of packaged clips (title, channel badge, captions). Positions are in the 1080×1920 frame
// of the webcam-over-game layout; DEFAULT_PACK_STYLE reproduces the look shipped before the style builder.

export type PackStyle = {
  title: { show: boolean; y: number; size: number; color1: string; color2: string; outline: number; shadow: number; pop: boolean };
  badge: { show: boolean; y: number; size: number; color: string };
  captions: { show: boolean; y: number; size: number; color: string; highlight: string; maxWords: number };
};

export const DEFAULT_PACK_STYLE: PackStyle = {
  title: { show: true, y: 630, size: 84, color1: "#FFFFFF", color2: "#FFE100", outline: 9, shadow: 5, pop: true },
  badge: { show: true, y: 540, size: 54, color: "#9146FF" },
  captions: { show: true, y: 1460, size: 76, color: "#FFFFFF", highlight: "#FFE100", maxWords: 3 },
};

/** Webcam band height of the packaged frame (agent CAM_H); the seam between webcam and game. */
export const PACK_CAM_H = 700;
export const LIMITS = {
  y: [0, 1880], titleSize: [40, 130], badgeSize: [30, 90], capSize: [40, 120], outline: [0, 16], shadow: [0, 12], maxWords: [1, 5],
} as const;

const HEX = /^#[0-9A-Fa-f]{6}$/;
const num = (v: unknown, d: number, [lo, hi]: readonly [number, number]) => { const n = Number(v); return Number.isFinite(n) ? Math.round(Math.min(hi, Math.max(lo, n))) : d; };
const col = (v: unknown, d: string) => (typeof v === "string" && HEX.test(v) ? v.toUpperCase() : d);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

/** Any stored/user input → a complete, clamped style (unknown keys dropped, missing ones defaulted). */
export function sanitizeStyle(raw: unknown): PackStyle {
  const r = (raw ?? {}) as Partial<Record<keyof PackStyle, Record<string, unknown>>>;
  const d = DEFAULT_PACK_STYLE, t = r.title ?? {}, b = r.badge ?? {}, c = r.captions ?? {};
  return {
    title: { show: bool(t["show"], d.title.show), y: num(t["y"], d.title.y, LIMITS.y), size: num(t["size"], d.title.size, LIMITS.titleSize),
      color1: col(t["color1"], d.title.color1), color2: col(t["color2"], d.title.color2), outline: num(t["outline"], d.title.outline, LIMITS.outline),
      shadow: num(t["shadow"], d.title.shadow, LIMITS.shadow), pop: bool(t["pop"], d.title.pop) },
    badge: { show: bool(b["show"], d.badge.show), y: num(b["y"], d.badge.y, LIMITS.y), size: num(b["size"], d.badge.size, LIMITS.badgeSize), color: col(b["color"], d.badge.color) },
    captions: { show: bool(c["show"], d.captions.show), y: num(c["y"], d.captions.y, LIMITS.y), size: num(c["size"], d.captions.size, LIMITS.capSize),
      color: col(c["color"], d.captions.color), highlight: col(c["highlight"], d.captions.highlight), maxWords: num(c["maxWords"], d.captions.maxWords, LIMITS.maxWords) },
  };
}

/** "#RRGGBB" → ASS colour "&HBBGGRR&". */
export function assColor(hex: string): string {
  const h = HEX.test(hex) ? hex.slice(1).toUpperCase() : "FFFFFF";
  return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`;
}
/** Same colour darkened (badge rim). */
export function darker(hex: string, f = 0.78): string {
  const h = HEX.test(hex) ? hex.slice(1) : "9146FF";
  const c = [0, 2, 4].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * f).toString(16).padStart(2, "0")).join("");
  return `#${c.toUpperCase()}`;
}

export type StylePreset = { id: string; name: string; style: PackStyle };
/** provider_configs "pack_style": named presets, which one is the default, and per-category overrides. */
export type StyleConfig = { presets: StylePreset[]; default_id: string; by_category: Record<string, string> };

export const DEFAULT_PRESET_ID = "default";
export function sanitizeStyleConfig(raw: unknown): StyleConfig {
  const r = (raw ?? {}) as Partial<StyleConfig>;
  const seen = new Set<string>();
  const presets = (Array.isArray(r.presets) ? r.presets : []).slice(0, 20).flatMap((p) => {
    const id = String((p as StylePreset)?.id ?? "").replace(/[^\w-]/g, "").slice(0, 40);
    if (!id || seen.has(id)) return []; seen.add(id);
    return [{ id, name: String((p as StylePreset).name ?? id).trim().slice(0, 40) || id, style: sanitizeStyle((p as StylePreset).style) }];
  });
  if (!presets.some((p) => p.id === DEFAULT_PRESET_ID)) presets.unshift({ id: DEFAULT_PRESET_ID, name: "Основной", style: DEFAULT_PACK_STYLE });
  const ids = new Set(presets.map((p) => p.id));
  const by_category: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.by_category ?? {})) if (typeof v === "string" && ids.has(v) && /^[\w-]{1,60}$/.test(k)) by_category[k] = v;
  const default_id = typeof r.default_id === "string" && ids.has(r.default_id) ? r.default_id : DEFAULT_PRESET_ID;
  return { presets, default_id, by_category };
}

/** Style for a clip: its category's preset, else the default preset. */
export function styleFor(cfg: StyleConfig, categoryId: string | null | undefined): PackStyle {
  const id = (categoryId && cfg.by_category[categoryId]) || cfg.default_id;
  return (cfg.presets.find((p) => p.id === id) ?? cfg.presets[0])?.style ?? DEFAULT_PACK_STYLE;
}
