import { describe, expect, it } from "vitest";
import { gameFocus, titleLines, buildAss } from "@/lib/pack-captions";

describe("game crop focus", () => {
  it("stays centred when the webcam sits in a corner outside the centre crop", () => {
    expect(gameFocus([0.78, 0.7, 0.2, 0.28], [0, 0, 1, 1])).toBe(0.5);
    expect(gameFocus([0.02, 0.05, 0.2, 0.3], [0, 0, 1, 1])).toBe(0.5);
  });
  it("moves just enough to clear a webcam that overlaps the centre crop", () => {
    const fx = gameFocus([0.6, 0.6, 0.2, 0.3], [0, 0, 1, 1]);
    expect(fx).toBeGreaterThan(0.1); expect(fx).toBeLessThan(0.5);
  });
});

describe("hook title", () => {
  it("keeps the writer's two lines, upper-cased, without hashtags/emoji", () => {
    expect(titleLines(["Ушёл красиво 🔥", "вывез все бабки #gta6"])).toEqual(["УШЁЛ КРАСИВО", "ВЫВЕЗ ВСЕ БАБКИ"]);
  });
  it("uses the bundled Montserrat only when the VPS reports it", () => {
    expect(buildAss([], undefined, 5, { title: ["А"], brandFont: true })).toContain("Style: Title,Inverk Montserrat Black,");
    expect(buildAss([], undefined, 5, { title: ["А"] })).toContain("Style: Title,DejaVu Sans,");
  });
  it("renders title and badge as persistent non-wrapping events", () => {
    const ass = buildAss([], undefined, 12, { title: ["А", "Б"], badge: "twitch.tv/x" });
    expect(ass).toContain("Title,,0,0,0,,{\\q2");
    expect(ass).toMatch(/Badge,,0,0,0,,\{\\an4\\fnDejaVu Sans\\fs54\\pos\(\d+,\d+\)\}twitch\.tv\/x/);
    expect(ass).toContain("\\p3}m "); // pill + Twitch logo as smooth ¼-px vector shapes
    expect(ass).toContain("{\\c&H00E1FF&}Б"); // second title line in yellow
    expect(ass).toContain("0:00:12.00");
  });
});
