// Clip category = which of the OWNER's categories a live clip belongs to (none are hard-coded).
// Evidence order: 1) the streamer's Twitch category at the moment (authoritative), 2) the scene timeline's game,
// both by exact alias match; 3) otherwise the vision model picks from the owner's list using their hints (fixes models
// that only know older titles, e.g. GTA VI seen as GTA V). Result is stored in jobs.plan.category and copied to packages.
import { matchCategory, majorityGame, sanitizeCategories, TWITCH_NOTE, type Category, type ClipCategory } from "@/lib/categories";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
async function admin(): Promise<Db> { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export async function getCategories(uid: string): Promise<Category[]> {
  return (await getCategoriesRow(uid)).items;
}
/** Categories plus when the owner last changed them (unmatched clips older than that are re-checked). */
export async function getCategoriesRow(uid: string): Promise<{ items: Category[]; updated_at: string | null }> {
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings,updated_at").eq("user_id", uid).eq("provider", "categories").maybeSingle();
  return { items: sanitizeCategories((data?.settings as { items?: unknown } | null)?.items), updated_at: data?.updated_at ?? null };
}
export async function saveCategories(uid: string, items: Category[]) {
  const db = await admin();
  await db.from("provider_configs").upsert({ user_id: uid, provider: "categories", settings: { items } as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
}

const FRAME_WAIT_MS = 20 * 60_000;
/** Twitch's own name for talk streams (platform vocabulary, not an owner category). */
const CHATTING_TWITCH = "Just Chatting";

/** Categorize up to `limit` recent uncategorized live clips (cron). One vision call at most per clip, only when needed. */
export async function drainCategorize(budgetMs = 15_000, onlyUser?: string, limit = 6) {
  const db = await admin(); const t0 = Date.now();
  let q = db.from("jobs").select("id,user_id,plan,created_at").eq("route", "live").in("status", ["completed", "succeeded"])
    .gte("created_at", new Date(Date.now() - 72 * 3600_000).toISOString()).is("plan->category", null).is("plan->>packaged_from", null).order("created_at", { ascending: false }).limit(limit);
  if (onlyUser) q = q.eq("user_id", onlyUser);
  const { data: jobs } = await q;
  const cats = new Map<string, { items: Category[]; updated_at: string | null }>();
  const catsOf = async (u: string) => { if (!cats.has(u)) cats.set(u, await getCategoriesRow(u)); return cats.get(u)!; };
  let done = 0;
  for (const j of jobs ?? []) {
    if (Date.now() - t0 > budgetMs) break;
    const list = (await catsOf(j.user_id)).items; if (!list.length) continue;
    try { await categorizeClip(db, j.user_id, j.id, list); done++; } catch (e) { console.error("categorize failed", (e as Error).message); }
  }
  // Owner added/edited categories: clips that matched nothing BEFORE that change get one more look (cheap for Twitch
  // evidence, one vision call otherwise). Their new `at` is after the change, so each clip is re-checked once per edit.
  if (done >= limit || Date.now() - t0 > budgetMs) return;
  let sq = db.from("jobs").select("id,user_id,plan").eq("route", "live").in("status", ["completed", "succeeded"])
    .gte("created_at", new Date(Date.now() - 72 * 3600_000).toISOString()).not("plan->category", "is", null).is("plan->category->>id", null)
    .is("plan->>packaged_from", null).order("created_at", { ascending: false }).limit(200);
  if (onlyUser) sq = sq.eq("user_id", onlyUser);
  const { data: unmatched } = await sq;
  for (const j of unmatched ?? []) {
    if (done >= limit || Date.now() - t0 > budgetMs) break;
    const c = (j.plan as { category?: ClipCategory } | null)?.category;
    const row = await catsOf(j.user_id);
    if (!c || !needsRecheck(c, row.updated_at) || !row.items.length) continue;
    try { await categorizeClip(db, j.user_id, j.id, row.items, true); done++; } catch (e) { console.error("recategorize failed", (e as Error).message); }
  }
}

/** An unmatched automatic category is stale once the owner changed the category list after it was decided. */
export function needsRecheck(c: ClipCategory, catsUpdatedAt: string | null): boolean {
  if (c.id || c.source === "owner" || !catsUpdatedAt) return false;
  return !c.at || Date.parse(c.at) < Date.parse(catsUpdatedAt);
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
      if (!result) {
        // Mostly talking to chat around the peak → the owner's category for Twitch's "Just Chatting", if they have one.
        const near = (obs ?? []).filter((o) => o.note !== TWITCH_NOTE && o.activity !== "unavailable" && Math.abs(Date.parse(o.frame_at) - Date.parse(peak)) < 4 * 60_000);
        const chat = near.filter((o) => o.activity === "chatting").length;
        const jc = near.length >= 2 && chat / near.length > 0.6 ? matchCategory(CHATTING_TWITCH, cats) : null;
        if (jc) result = { id: jc.id, name: jc.name, game: CHATTING_TWITCH, confidence: 0.7, source: "scenes", at: now };
      }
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
Decide which of the owner's categories the clip belongs to (usually the GAME on screen). Categories:
${list}
Use the hints: models often confuse new releases with older titles of the same series, so trust distinctive visual hints over your prior knowledge.
Some categories may describe non-gameplay content (e.g. the streamer just talking to chat); pick one only if its hints fit what is on screen.
If nothing matches, use null. Return strict JSON {"category_id": string|null, "game": string|null, "confidence": 0..1}.`;
  try {
    const { aiRespond } = await import("@/lib/providers/llm.server");
    const r = await aiRespond({ instructions, input: [{ role: "user", content: [{ type: "input_text", text: "Which category?" }, ...frames.map((f) => ({ type: "input_image" as const, image_url: f, detail: "low" }))] }] }, { task: "category", json: true, maxTokens: 200, userId: uid });
    const j = JSON.parse(r.output_text) as { category_id?: string | null; game?: string | null; confidence?: number };
    const c = cats.find((x) => x.id === j.category_id) ?? null;
    const conf = Math.max(0, Math.min(1, Number(j.confidence ?? 0)));
    return { id: c && conf >= 0.5 ? c.id : null, name: c && conf >= 0.5 ? c.name : null, game: j.game ? String(j.game).slice(0, 120) : null, confidence: conf, source: "vision", at };
  } catch { return { id: null, name: null, game: null, confidence: 0, source: "none", at }; }
}
