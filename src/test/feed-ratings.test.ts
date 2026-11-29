import { describe, expect, it } from "vitest";
import { ratedRank } from "@/lib/autopost";

describe("owner feed ratings", () => {
  it("👎 removes a clip from packing/posting", () => expect(ratedRank(80, -1)).toBeNull());
  it("👍 lifts a clip but does not guarantee it", () => { expect(ratedRank(40, 1)).toBe(60); expect(ratedRank(40, 1)!).toBeLessThan(ratedRank(90, undefined)!); });
  it("unrated keeps its rank", () => expect(ratedRank(55, undefined)).toBe(55));
});
