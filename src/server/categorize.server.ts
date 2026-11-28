// Clip category = which of the OWNER's categories a live clip belongs to (none are hard-coded).
// Evidence order: 1) the streamer's Twitch category at the moment (authoritative), 2) the scene timeline's game,
// both by exact alias match; 3) otherwise the vision model picks from the owner's list using their hints (fixes models
// that only know older titles, e.g. GTA VI seen as GTA V). Result is stored in jobs.plan.category and copied to packages.
import { matchCategory, majorityGame, sanitizeCategories, TWITCH_NOTE, type Category, type ClipCategory } from "@/lib/categories";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
async function admin(): Promise<Db> { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export async function getCategories(uid: string): Promise<Category[]> {
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "categories").maybeSingle();
  return sanitizeCategories((data?.settings as { items?: unknown } | null)?.items);
}
export async function saveCategories(uid: string, items: Category[]) {
  const db = await admin();
  await db.from("provider_configs").upsert({ user_id: uid, provider: "categories", settings: { items } as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
}

const FRAME_WAIT_MS = 20 * 60_000;

/** Categorize up to `limit` recent uncategorized live clips (cron). One vision call at most per clip, only when needed. */
export async function drainCategorize(budgetMs = 15_000, onlyUser?: string, limit = 6) {
  const db = await admin(); const t0 = Date.now();
  let q = db.from("jobs").select("id,user_id,plan,created_at").eq("route", "live").in("status", ["completed", "succeeded"])
    .gte("created_at", new Date(Date.now() - 72 * 3600_000).toISOString()).is("plan->category", null).is("plan->>packaged_from", null).order("created_at", { ascending: false }).limit(limit);
  if (onlyUser) q = q.eq("user_id", onlyUser);
  const { data: jobs } = await q;
  const cats = new Map<string, Category[]>();
  for (const j of jobs ?? []) {
    if (Date.now() - t0 > budgetMs) break;
    if (!cats.has(j.user_id)) cats.set(j.user_id, await getCategories(j.user_id));
    const list = cats.get(j.user_id)!; if (!list.length) continue;
    try { await categorizeClip(db, j.user_id, j.id, list); } catch (e) { console.error("categorize failed", (e as Error).message); }
  }
}

export async function categorizeClip(db: Db, uid: string, jobId: string, cats: Category[], force = false): Promise<ClipCategory | null> {
  const { data: job } = await db.from("jobs").select("id,plan,created_at").eq("id", jobId).eq("user_id", uid).maybeSingle();
  if (!job) return null;
  const plan = (job.plan ?? {}) as { category?: ClipCategory; live?: { peak_at?: string } };
  if (plan.category && !force) return plan.category;
  const { data: h } = await db.from("live_highlights").select("monitor_id,peak_at").eq("job_id", jobId).eq("user_id", uid).limit(1).maybeSingle();
  const peak = h?.peak_at ?? plan.live?.peak_at ?? job.created_at;
  let result: ClipCategory | null = null;
  const now = new Date().toISOString();

  if (h) {
    const from = new Date(Date.parse(peak) - 15 * 60_000).toISOString(), to = new Date(Date.parse(peak) + 3 * 60_000).toISOString();
    const { data: obs } = await db.from("live_scene_checks").select("game,frame_at,note,activity").eq("monitor_id", h.monitor_id).gte("frame_at", from).lte("frame_at", to).order("frame_at", { ascending: false }).limit(60);
    const twitch = (obs ?? []).find((o) => o.note === TWITCH_NOTE && o.game);
    const tc = matchCategory(twitch?.game, cats);
    if (twitch) result = { id: tc?.id ?? null, name: tc?.name ?? null, game: twitch.game, confidence: tc ? 0.95 : 0.9, source: "twitch", at: now };
    if (!result) {
      const scenes = (obs ?? []).filter((o) => o.note !== TWITCH_NOTE && ["gameplay", "menu"].includes(o.activity) && Math.abs(Date.parse(o.frame_at) - Date.parse(peak)) < 4 * 60_000);
      const g = majorityGame(scenes.map((o) => ({ game: o.game, at: o.frame_at })));
      const sc = matchCategory(g, cats);
      if (sc) result = { id: sc.id, name: sc.name, game: g, confidence: 0.75, source: "scenes", at: now };
    }
  }
  if (!result) {
    const { data: ca } = await db.from("clip_analysis").select("frames").eq("job_id", jobId).eq("user_id", uid).not("frames", "is", null).limit(1).maybeSingle();
    const frames = (ca?.frames ?? []) as { jpeg?: string }[];
    const pick = [frames[Math.floor(frames.length / 3)], frames[Math.floor((2 * frames.length) / 3)]].map((f) => f?.jpeg).filter(Boolean) as string[];
    if (!pick.length) {
      if (Date.now() - Date.parse(job.created_at) < FRAME_WAIT_MS) return null; // frames arrive with clip analysis; try again later
      result = { id: null, name: null, game: null, confidence: 0, source: "none", at: now };
    } else result = await visionCategory(uid, pick, cats, now);
  }
  await db.from("jobs").update({ plan: { ...plan, category: result } as never }).eq("id", jobId).eq("user_id", uid);
  // Packaged copies follow their source.
  await syncPackaged(db, uid, jobId, result);
  return result;
}

export async function syncPackaged(db: Db, uid: string, srcJob: string, cat: ClipCategory | null) {
  const { data: copies } = await db.from("jobs").select("id,plan").eq("user_id", uid).eq("plan->>packaged_from", srcJob).limit(5);
  for (const c of copies ?? []) await db.from("jobs").update({ plan: { ...(c.plan as object ?? {}), category: cat } as never }).eq("id", c.id);
}

async function visionCategory(uid: string, frames: string[], cats: Category[], at: string): Promise<ClipCategory> {
  const list = cats.map((c) => `- id "${c.id}": ${c.name}${c.aliases.length ? ` (also: ${c.aliases.join(", ")})` : ""}${c.hints ? ` — ${c.hints}` : ""}`).join("\n");
  const instructions = `Frames from one short clip of a live game stream (vertical clip; the stream picture is the band in the middle).
Decide which of the owner's categories the GAME on screen belongs to. Categories:
${list}
Use the hints: models often confuse new releases with older titles of the same series, so trust distinctive visual hints over your prior knowledge.
If the game matches none of the categories (or the screen is not gameplay), use null. Return strict JSON {"category_id": string|null, "game": string|null, "confidence": 0..1}.`;
  try {
    const { aiRespond } = await import("@/lib/providers/llm.server");
    const r = await aiRespond({ instructions, input: [{ role: "user", content: [{ type: "input_text", text: "Which category?" }, ...frames.map((f) => ({ type: "input_image" as const, image_url: f, detail: "low" }))] }] }, { task: "category", json: true, maxTokens: 200, userId: uid });
    const j = JSON.parse(r.output_text) as { category_id?: string | null; game?: string | null; confidence?: number };
    const c = cats.find((x) => x.id === j.category_id) ?? null;
    const conf = Math.max(0, Math.min(1, Number(j.confidence ?? 0)));
    return { id: c && conf >= 0.5 ? c.id : null, name: c && conf >= 0.5 ? c.name : null, game: j.game ? String(j.game).slice(0, 120) : null, confidence: conf, source: "vision", at };
  } catch { return { id: null, name: null, game: null, confidence: 0, source: "none", at }; }
}
