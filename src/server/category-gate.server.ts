// Cost gate (owner decision 2026-11-29): no paid analysis while a stream plays something outside the owner's
// categories — those clips can never be posted. Twitch reports the stream's category for free (Helix poll logged in
// live_scene_checks with TWITCH_NOTE); an unknown or stale category never blocks (YouTube, API gaps).
import { TWITCH_NOTE, matchCategory, type Category } from "@/lib/categories";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
const STALE_MS = 30 * 60_000;
let cats: { uid: string; at: number; items: Category[] } | null = null;

async function categoriesOf(uid: string): Promise<Category[]> {
  if (cats && cats.uid === uid && Date.now() - cats.at < 5 * 60_000) return cats.items;
  const { getCategories } = await import("./categorize.server");
  cats = { uid, at: Date.now(), items: await getCategories(uid) };
  return cats.items;
}

/** The stream's Twitch category when it is known, fresh and outside the owner's categories; otherwise null. */
export async function offCategoryGame(db: Db, uid: string, monitorId: string, at: Date = new Date()): Promise<string | null> {
  const { data: last } = await db.from("live_scene_checks").select("game,frame_at").eq("monitor_id", monitorId).eq("user_id", uid)
    .eq("note", TWITCH_NOTE).lte("frame_at", new Date(at.getTime() + 60_000).toISOString()).order("frame_at", { ascending: false }).limit(1).maybeSingle();
  if (!last?.game || at.getTime() - Date.parse(last.frame_at) > STALE_MS) return null;
  const list = await categoriesOf(uid);
  if (!list.length) return null; // no categories configured: nothing to filter by
  return matchCategory(last.game, list) ? null : last.game;
}
