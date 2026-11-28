/** Marks scene-timeline rows written from the Twitch API stream category (authoritative game). */
export const TWITCH_NOTE = "Twitch API: категория трансляции";

// Pure: owner-defined clip categories (no game is hard-coded in the app) and exact matching of a game name to them.

export type Category = {
  id: string;            // stable slug
  name: string;          // display name, e.g. "GTA VI"
  aliases: string[];     // other spellings the stream/vision may report, e.g. "Grand Theft Auto VI", "GTA 6"
  hints: string;         // visual hints for the vision model (setting, HUD, characters, release date…)
  twitch: string;        // exact Twitch category name (Helix game_name), "" when not on Twitch
};
export type ClipCategory = { id: string | null; name: string | null; game: string | null; confidence: number; source: "twitch" | "scenes" | "vision" | "owner" | "none"; at: string };

/** Normalize for exact comparison: case, punctuation, ™/®, extra spaces. Never substring — "GTA V" must not match "GTA VI". */
export const normGame = (s: string) => s.toLowerCase().replace(/[™®©:'’".,!?()\-–—]/g, " ").replace(/\s+/g, " ").trim();

export function matchCategory(game: string | null | undefined, cats: Category[]): Category | null {
  if (!game) return null;
  const g = normGame(game);
  return cats.find((c) => [c.name, c.twitch, ...c.aliases].filter(Boolean).some((n) => normGame(n) === g)) ?? null;
}

export const slugify = (s: string) => normGame(s).replace(/[^a-z0-9а-яё]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "cat";

export function sanitizeCategories(raw: unknown): Category[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(); const out: Category[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const name = String(r?.["name"] ?? "").trim().slice(0, 60); if (!name) continue;
    let id = String(r?.["id"] ?? "").trim() || slugify(name); while (seen.has(id)) id += "-2"; seen.add(id);
    const aliases = (Array.isArray(r?.["aliases"]) ? (r["aliases"] as unknown[]) : String(r?.["aliases"] ?? "").split(","))
      .map((a) => String(a).trim()).filter(Boolean).slice(0, 12).map((a) => a.slice(0, 60));
    out.push({ id, name, aliases, hints: String(r?.["hints"] ?? "").slice(0, 600), twitch: String(r?.["twitch"] ?? "").trim().slice(0, 80) });
  }
  return out.slice(0, 30);
}

/** Majority game among observations (most recent breaks ties). */
export function majorityGame(rows: { game: string | null; at: string }[]): string | null {
  const count = new Map<string, { n: number; last: number }>();
  for (const r of rows) if (r.game) { const c = count.get(r.game) ?? { n: 0, last: 0 }; c.n++; c.last = Math.max(c.last, Date.parse(r.at)); count.set(r.game, c); }
  return [...count.entries()].sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last)[0]?.[0] ?? null;
}
