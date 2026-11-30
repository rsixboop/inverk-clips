import { describe, expect, it } from "vitest";
import { hasProfanity, maskProfanity } from "@/lib/profanity";

describe("profanity", () => {
  it("masks swears in titles and speech", () => {
    expect(maskProfanity("И ПОСЛАЛ НАХУЙ")).toBe("И ПОСЛАЛ Н***Й");
    for (const w of ["блядь", "пиздец", "охуенно", "заебал", "нихуя", "сука", "fuck"]) expect(hasProfanity(w)).toBe(true);
  });
  it("leaves ordinary words alone", () => {
    for (const w of ["небо", "хлеба", "употреблять", "сукно", "колебаться", "страховка", "хулиган", "хурма", "охрана", "нехватка"]) expect(hasProfanity(w)).toBe(false);
  });
});
