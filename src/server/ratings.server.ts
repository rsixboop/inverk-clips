// Owner ratings of raw live clips (feed 👍/👎). Rows provider_configs "rating:<raw clip job>".
// 👎 = never packaged or posted; 👍 = ranked higher (not guaranteed); both feed the speech judge as taste examples.
type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export type Rating = { v: 1 | -1; at: string; reason: string | null; channel: string | null };
export const RATING_KEY = "rating:";

/** Ratings for the given raw clip ids (chunked), or the newest 2000 when ids are omitted. */
export async function getRatings(db: Db, uid: string, jobIds?: string[]): Promise<Map<string, Rating>> {
  const out = new Map<string, Rating>();
  const put = (rows: { provider: string; settings: unknown }[] | null) => {
    for (const r of rows ?? []) { const s = r.settings as Rating; if (s && (s.v === 1 || s.v === -1)) out.set(r.provider.slice(RATING_KEY.length), s); }
  };
  if (!jobIds) {
    const { data } = await db.from("provider_configs").select("provider,settings").eq("user_id", uid).like("provider", `${RATING_KEY}%`).order("updated_at", { ascending: false }).limit(2000);
    put(data);
    return out;
  }
  const ids = [...new Set(jobIds)];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("provider_configs").select("provider,settings").eq("user_id", uid).in("provider", ids.slice(i, i + 100).map((id) => RATING_KEY + id));
    put(data);
  }
  return out;
}

export async function setRating(db: Db, uid: string, jobId: string, v: 1 | -1 | 0, meta: { reason: string | null; channel: string | null }) {
  const provider = RATING_KEY + jobId;
  if (v === 0) { await db.from("provider_configs").delete().eq("user_id", uid).eq("provider", provider); return; }
  const at = new Date().toISOString();
  const { error } = await db.from("provider_configs").upsert({ user_id: uid, provider, settings: { v, at, reason: meta.reason, channel: meta.channel } as never, updated_at: at }, { onConflict: "user_id,provider" });
  if (error) throw new Error(error.message);
}

/** Few-shot taste block for the speech judge: newest liked/disliked moments (judge reasons), compact. */
export function tasteBlock(ratings: Rating[], perSide = 4): string {
  const pick = (v: 1 | -1) => ratings.filter((r) => r.v === v && r.reason).slice(0, perSide).map((r) => `- ${r.reason!.replace(/\s+/g, " ").slice(0, 140)}`);
  const liked = pick(1), disliked = pick(-1);
  if (!liked.length && !disliked.length) return "";
  return ["", "The channel owner rated earlier clips. Lean towards moments like the liked ones and away from the disliked ones (taste guide, not a hard rule):",
    liked.length ? `Liked:\n${liked.join("\n")}` : "", disliked.length ? `Disliked:\n${disliked.join("\n")}` : ""].filter(Boolean).join("\n");
}

let tasteCache: { uid: string; at: number; text: string } | null = null;
/** Cached per isolate for 10 minutes so the judge does not add a query per call. */
export async function ownerTaste(db: Db, uid: string): Promise<string> {
  if (tasteCache && tasteCache.uid === uid && Date.now() - tasteCache.at < 10 * 60_000) return tasteCache.text;
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", `${RATING_KEY}%`).order("updated_at", { ascending: false }).limit(60);
  const { audience, audienceTaste } = await import("./audience.server");
  const viewers = await audience(db, uid).then(audienceTaste).catch(() => "");
  const text = tasteBlock((data ?? []).map((r) => r.settings as Rating)) + viewers;
  tasteCache = { uid, at: Date.now(), text };
  return text;
}
