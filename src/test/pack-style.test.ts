import { describe, expect, it } from "vitest";
import { DEFAULT_PACK_STYLE, assColor, sanitizeStyle, sanitizeStyleConfig, styleFor } from "@/lib/pack-style";
import { buildAss } from "@/lib/pack-captions";

describe("pack style", () => {
  it("converts #RRGGBB to ASS BGR", () => expect(assColor("#9146FF")).toBe("&HFF4691&"));
  it("clamps and fills a partial style", () => {
    const s = sanitizeStyle({ title: { y: 99999, color1: "red", size: 10 }, captions: { maxWords: 9 } });
    expect(s.title.y).toBe(1880); expect(s.title.color1).toBe("#FFFFFF"); expect(s.title.size).toBe(40); expect(s.captions.maxWords).toBe(5);
    expect(s.badge).toEqual(DEFAULT_PACK_STYLE.badge);
  });
  it("always has a default preset and picks a category preset", () => {
    const cfg = sanitizeStyleConfig({ presets: [{ id: "dota", name: "Dota", style: { title: { color2: "#00FF00" } } }], by_category: { "dota-2": "dota", x: "missing" } });
    expect(cfg.presets.map((p) => p.id)).toEqual(["default", "dota"]);
    expect(cfg.by_category).toEqual({ "dota-2": "dota" });
    expect(styleFor(cfg, "dota-2").title.color2).toBe("#00FF00");
    expect(styleFor(cfg, "gta-vi")).toEqual(DEFAULT_PACK_STYLE);
  });
  it("buildAss follows style colours and toggles", () => {
    const st = sanitizeStyle({ title: { color2: "#FF0000", pop: false }, badge: { show: false }, captions: { highlight: "#00FF00" } });
    const ass = buildAss([{ word: "а", start: 0, end: 1 }, { word: "б", start: 1, end: 2 }], undefined, 5, { title: ["X", "Y"], badge: "twitch.tv/x", style: st });
    expect(ass).toContain("{\\c&H0000FF&}Y");
    expect(ass).not.toContain("\\t(0,220");
    expect(ass).not.toContain("twitch.tv/x");
    expect(ass).toContain("{\\c&H00FF00&\\fscx108");
  });
});
