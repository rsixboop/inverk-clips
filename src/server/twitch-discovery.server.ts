// Twitch Helix discovery through the Lovable connector gateway: who is live now in an owner category.
// Shared by the Эфиры page and Phil's API so both see the same real-time data.
import { getCategories } from "./categorize.server";

export async function helix(path: string) {
  const key = process.env["TWITCH_API_KEY"], gw = process.env["LOVABLE_API_KEY"];
  if (!key || !gw) throw new Error("Twitch API не подключён");
  const r = await fetch(`https://connector-gateway.lovable.dev/twitch/${path}`, { headers: { Authorization: `Bearer ${gw}`, "X-Connection-Api-Key": key }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Twitch API ${r.status}: ${(await r.text()).slice(0, 120)}`);
  return r.json() as Promise<{ data?: Record<string, unknown>[] }>;
}

export async function searchTwitchCategories(query: string) {
  const j = await helix(`search/categories?query=${encodeURIComponent(query)}&first=10`);
  return (j.data ?? []).map((g) => ({ id: String(g["id"]), name: String(g["name"]) }));
}

/** Live streams in the category's Twitch game, biggest first, excluding channels already watched by the owner. */
export async function suggestStreams(uid: string, categoryId: string, language: string | null) {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const cat = (await getCategories(uid)).find((c) => c.id === categoryId);
  if (!cat?.twitch) throw new Error("У категории не указана категория Twitch");
  const g = await helix(`games?name=${encodeURIComponent(cat.twitch)}`);
  const gameId = g.data?.[0]?.["id"]; if (!gameId) throw new Error(`Twitch не нашёл категорию «${cat.twitch}»`);
  const s = await helix(`streams?game_id=${encodeURIComponent(String(gameId))}&first=50${language ? `&language=${language}` : ""}`);
  const { data: mons } = await db.from("live_monitors").select("input,channel_title").eq("user_id", uid).is("archived_at", null);
  const watched = new Set((mons ?? []).flatMap((m) => [String(m.channel_title ?? "").toLowerCase(), String(m.input ?? "").toLowerCase().replace(/.*twitch\.tv\//, "").replace(/\/.*/, "")]));
  return (s.data ?? []).map((x) => ({ login: String(x["user_login"]), name: String(x["user_name"]), viewers: Number(x["viewer_count"] ?? 0), title: String(x["title"] ?? "").slice(0, 140), language: String(x["language"] ?? ""), started_at: String(x["started_at"] ?? "") }))
    .filter((x) => !watched.has(x.login.toLowerCase()) && !watched.has(x.name.toLowerCase()));
}
