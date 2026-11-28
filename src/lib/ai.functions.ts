import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

/** Benchmark: saved clip_analysis frames (+ ASR) × candidate models × {describe, verdict}. Hard total cap across all runs. */
export const BENCH_CAP_USD = 5;
const BENCH_PREFIX = "ai_bench:";
const BENCH_TASKS = ["describe", "verdict"] as const;
const RESERVE_USD = 0.05; // worst-case single call reserved before submitting, so parallel calls cannot overshoot the cap

const VERDICT_INSTRUCTIONS = `You see frames (oldest first, with clip seconds) from a vertical clip of a live game stream, plus timestamped mixed ASR (streamer + game audio, speaker unknown).
Judge game events from visible pixels: HUD, kill feed, hero portraits, health bars, death/respawn timers, announcer banners. Never infer an event from speech alone.
Return strict JSON:
{"game": string|null,
 "pov": "streamer_player" | "spectator_or_caster" | "non_game" | "unknown",
 "events": [{"t": seconds, "type": "kill"|"death"|"assist"|"teamfight"|"objective"|"other", "by": "streamer"|"ally"|"enemy"|"unknown", "victim": "streamer"|"ally"|"enemy"|"unknown", "evidence": "short visible evidence"}],
 "clip_worthy": 0..1,
 "summary_ru": "one sentence in Russian"}
"streamer" = the hero the streamer controls (camera-locked POV hero in a player view). In a spectator/caster view nobody is "streamer". Use "unknown" when the kill feed or portraits are not legible.`;

export const aiStatus = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { getAiSettings, MODEL_CHOICES, MODEL_PRICES } = await import("@/lib/providers/llm.server");
  const { falConfigured } = await import("@/lib/providers/fal");
  const { s } = await getAiSettings(context.userId);
  const db = await admin();
  const { data: rows } = await db.from("provider_configs").select("provider,settings,updated_at").eq("user_id", context.userId).like("provider", `${BENCH_PREFIX}%`).limit(500);
  const items = (rows ?? []).map((r) => ({ id: r.provider.slice(BENCH_PREFIX.length), ...(r.settings as Record<string, unknown>), updated_at: r.updated_at }));
  const benchSpent = items.reduce((t, i) => t + Number((i as { cost_usd?: number }).cost_usd ?? 0), 0);
  return { configured: falConfigured(), settings: s, models: MODEL_CHOICES, prices: MODEL_PRICES, bench: { cap_usd: BENCH_CAP_USD, spent_usd: benchSpent, items } };
});

export const aiSaveSettings = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ vision_model: z.string().max(80), text_model: z.string().max(80), daily_cap_usd: z.number().min(0.1).max(50) }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { getAiSettings, saveAiSettings, MODEL_CHOICES } = await import("@/lib/providers/llm.server");
    if (!MODEL_CHOICES.includes(data.vision_model) || !MODEL_CHOICES.includes(data.text_model)) throw new Error("Неизвестная модель");
    const { s } = await getAiSettings(context.userId);
    await saveAiSettings(context.userId, { ...s, ...data });
    return { ok: true };
  });

/** Creates pending benchmark items (no paid calls). Existing finished items are kept; only missing combinations are added. */
export const benchPlan = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ models: z.array(z.string().max(80)).min(1).max(4), clips: z.number().int().min(1).max(12) }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { MODEL_CHOICES } = await import("@/lib/providers/llm.server");
    if (data.models.some((m) => !MODEL_CHOICES.includes(m))) throw new Error("Неизвестная модель");
    const db = await admin();
    const { data: clips } = await db.from("clip_analysis").select("id").eq("user_id", context.userId).not("frames", "is", null).order("created_at", { ascending: false }).limit(data.clips);
    const rows = (clips ?? []).flatMap((c) => data.models.flatMap((m) => BENCH_TASKS.map((t) => ({
      user_id: context.userId, provider: `${BENCH_PREFIX}${c.id}|${m}|${t}`, settings: { clip_id: c.id, model: m, task: t, status: "pending" } as never,
    }))));
    if (rows.length) await db.from("provider_configs").upsert(rows, { onConflict: "user_id,provider", ignoreDuplicates: true });
    return { planned: rows.length, clips: clips?.length ?? 0 };
  });

/** Runs ONE pending item (one paid call), enforcing the cumulative benchmark cap before submitting. */
export const benchRun = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().max(200) }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin(); const key = `${BENCH_PREFIX}${data.id}`;
    const { data: row } = await db.from("provider_configs").select("settings").eq("user_id", context.userId).eq("provider", key).maybeSingle();
    const it = row?.settings as { clip_id: string; model: string; task: string; status: string } | undefined;
    if (!it) throw new Error("Нет такого пункта теста");
    if (it.status !== "pending") return { skipped: true, status: it.status };
    const { data: all } = await db.from("provider_configs").select("settings").eq("user_id", context.userId).like("provider", `${BENCH_PREFIX}%`).limit(1000);
    const spent = (all ?? []).reduce((t, r) => t + Number((r.settings as { cost_usd?: number }).cost_usd ?? 0), 0);
    const running = (all ?? []).filter((r) => (r.settings as { status?: string }).status === "running").length;
    if (spent + (running + 1) * RESERVE_USD > BENCH_CAP_USD) return { stopped: true, reason: `Лимит теста $${BENCH_CAP_USD} достигнут`, spent };
    // Claim: compare-and-set on status so two tabs cannot run (and pay for) the same item twice.
    const { data: claimed } = await db.from("provider_configs").update({ settings: { ...it, status: "running" } as never, updated_at: new Date().toISOString() })
      .eq("user_id", context.userId).eq("provider", key).eq("settings->>status", "pending").select("id").maybeSingle();
    if (!claimed) return { skipped: true, status: "taken" };
    const { data: clip } = await db.from("clip_analysis").select("frames,words").eq("id", it.clip_id).eq("user_id", context.userId).maybeSingle();
    const frames = ((clip?.frames ?? []) as { second: number; jpeg: string }[]).filter((f) => typeof f?.jpeg === "string").slice(0, 12);
    const speech = Array.isArray(clip?.words) ? (clip!.words as { start?: number; word?: string }[]).map((w) => `${w.start}s ${w.word}`).join(" ").slice(0, 16000) : "unavailable";
    let result: Record<string, unknown>;
    try {
      if (it.task === "describe") {
        const { describeFrames } = await import("@/server/clip-description.server");
        const r = await describeFrames({ frames, speech }, { model: it.model, budget: "none" });
        result = { output: r.description, cost_usd: r.cost_usd, ms: r.ms };
      } else {
        const { aiRespond } = await import("@/lib/providers/llm.server");
        const r = await aiRespond({ instructions: VERDICT_INSTRUCTIONS, input: [{ role: "user", content: [
          { type: "input_text", text: `Mixed ASR (speaker unknown): ${speech}` },
          ...frames.flatMap((f) => [{ type: "input_text" as const, text: `${f.second.toFixed(1)} s` }, { type: "input_image" as const, image_url: f.jpeg, detail: "high" }]),
        ] }] }, { task: "benchmark", model: it.model, json: true, budget: "none", maxTokens: 1500 });
        let parsed: unknown = null; try { parsed = JSON.parse(r.output_text); } catch { /* kept as raw text */ }
        result = { output: parsed ?? r.output_text, json_ok: parsed !== null, cost_usd: r.cost_usd, ms: r.ms, tokens: [r.input_tokens, r.output_tokens] };
      }
      result["status"] = "done";
    } catch (e) {
      // A failed call may still have been billed; record a conservative reservation so the cap stays safe.
      result = { status: "error", error: (e as Error).message.slice(0, 300), cost_usd: RESERVE_USD / 5 };
    }
    await db.from("provider_configs").update({ settings: { ...it, ...result } as never, updated_at: new Date().toISOString() }).eq("user_id", context.userId).eq("provider", key);
    return { ok: true, status: result["status"] };
  });

// ---------- clip packaging (layout + captions, rendered on the VPS) ----------
export const packClip = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ job_id: z.string().uuid() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { requestPack, drainPacks } = await import("@/server/pack.server");
    const s = await requestPack(context.userId, data.job_id);
    await drainPacks(8_000, context.userId).catch(() => undefined);
    return { state: s.state };
  });

/** Pack states for the owner; also advances due rows (an open Clips tab drives packaging between cron ticks). */
export const packStates = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { listPacks, drainPacks } = await import("@/server/pack.server");
  await drainPacks(10_000, context.userId).catch(() => undefined);
  return listPacks(context.userId);
});

// ---------- autoposting ----------
const ruleSchema = z.object({
  enabled: z.boolean(), categories: z.array(z.string().max(40)).max(30), monitors: z.array(z.string().uuid()).max(50),
  times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).max(8), mode: z.enum(["queue", "schedule", "draft"]), hashtags: z.string().max(200),
  per_day: z.number().int().min(1).max(10), queue_max: z.number().int().min(1).max(10),
}).strict();

export const autopostGet = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { getAutopost, listLedger } = await import("@/server/autopost.server");
  const db = await admin();
  const { data: monitors } = await db.from("live_monitors").select("id,channel_title,input,platform,archived_at").eq("user_id", context.userId).is("archived_at", null);
  return { settings: await getAutopost(context.userId), ledger: await listLedger(context.userId), monitors: monitors ?? [] };
});

export const autopostSave = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ enabled: z.boolean(), max_auto_packs_per_day: z.number().int().min(0).max(60), accounts: z.record(z.string().regex(/^[a-f0-9]{24}$/), ruleSchema) }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { getAutopost, saveAutopost } = await import("@/server/autopost.server");
    const cur = await getAutopost(context.userId);
    await saveAutopost(context.userId, { ...cur, ...data });
    return { ok: true };
  });

export const autopostRun = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { drainAutopost } = await import("@/server/autopost.server");
  const notes = await drainAutopost(25_000, context.userId, true);
  return { note: notes[context.userId] ?? "автопостинг выключен" };
});

// ---------- categories (owner-defined; nothing is hard-coded) ----------
const catSchema = z.object({ id: z.string().max(40).optional(), name: z.string().min(1).max(60), aliases: z.array(z.string().max(60)).max(12), hints: z.string().max(600), twitch: z.string().max(80) }).strict();

export const categoriesGet = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { getCategories } = await import("@/server/categorize.server");
  return getCategories(context.userId);
});

export const categoriesSave = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ items: z.array(catSchema).max(30) }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { saveCategories } = await import("@/server/categorize.server");
    const { sanitizeCategories } = await import("@/lib/categories");
    const items = sanitizeCategories(data.items);
    await saveCategories(context.userId, items);
    return items;
  });

/** Owner correction of a clip's category (source "owner"); packaged copies follow. */
export const setClipCategory = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ job_id: z.string().uuid(), category_id: z.string().max(40).nullable() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { getCategories, syncPackaged } = await import("@/server/categorize.server");
    const db = await admin();
    const cats = await getCategories(context.userId);
    const c = data.category_id ? cats.find((x) => x.id === data.category_id) : null;
    if (data.category_id && !c) throw new Error("Нет такой категории");
    const { data: job } = await db.from("jobs").select("id,plan").eq("id", data.job_id).eq("user_id", context.userId).maybeSingle();
    if (!job) throw new Error("Клип не найден");
    const plan = (job.plan ?? {}) as { packaged_from?: string };
    const src = plan.packaged_from ?? job.id;
    const cat = { id: c?.id ?? null, name: c?.name ?? null, game: null, confidence: 1, source: "owner" as const, at: new Date().toISOString() };
    const { data: srcJob } = await db.from("jobs").select("plan").eq("id", src).eq("user_id", context.userId).maybeSingle();
    await db.from("jobs").update({ plan: { ...((srcJob?.plan ?? {}) as object), category: cat } as never }).eq("id", src).eq("user_id", context.userId);
    await syncPackaged(db, context.userId, src, cat);
    return cat;
  });

/** Re-run categorization for recent clips (after editing categories). Bounded; vision only where needed. */
export const recategorize = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const db = await admin();
  const { data } = await db.from("jobs").select("id,plan").eq("user_id", context.userId).eq("route", "live").gte("created_at", new Date(Date.now() - 72 * 3600_000).toISOString()).is("plan->>packaged_from", null).limit(200);
  let reset = 0;
  for (const j of data ?? []) {
    const p = (j.plan ?? {}) as { category?: { source?: string } };
    if (p.category && p.category.source !== "owner") { const { category: _c, ...rest } = p as Record<string, unknown>; await db.from("jobs").update({ plan: rest as never }).eq("id", j.id); reset++; }
  }
  const { drainCategorize } = await import("@/server/categorize.server");
  await drainCategorize(20_000, context.userId, 8);
  return { reset };
});

// ---------- Twitch discovery (Helix via the connector gateway) ----------
async function helix(path: string) {
  const key = process.env["TWITCH_API_KEY"], gw = process.env["LOVABLE_API_KEY"];
  if (!key || !gw) throw new Error("Twitch API не подключён");
  const r = await fetch(`https://connector-gateway.lovable.dev/twitch/${path}`, { headers: { Authorization: `Bearer ${gw}`, "X-Connection-Api-Key": key }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Twitch API ${r.status}: ${(await r.text()).slice(0, 120)}`);
  return r.json() as Promise<{ data?: Record<string, unknown>[] }>;
}

export const twitchSearchCategories = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ query: z.string().min(2).max(80) }).strict().parse(d))
  .handler(async ({ data }) => {
    const j = await helix(`search/categories?query=${encodeURIComponent(data.query)}&first=10`);
    return (j.data ?? []).map((g) => ({ id: String(g["id"]), name: String(g["name"]) }));
  });

/** Live streams right now in a category's Twitch game, biggest first, excluding channels already watched. */
export const twitchSuggest = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ category_id: z.string().max(40), language: z.string().regex(/^[a-z]{2}$/).nullable() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const { getCategories } = await import("@/server/categorize.server");
    const cat = (await getCategories(context.userId)).find((c) => c.id === data.category_id);
    if (!cat?.twitch) throw new Error("У категории не указана категория Twitch");
    const g = await helix(`games?name=${encodeURIComponent(cat.twitch)}`);
    const gameId = g.data?.[0]?.["id"]; if (!gameId) throw new Error(`Twitch не нашёл категорию «${cat.twitch}»`);
    const s = await helix(`streams?game_id=${encodeURIComponent(String(gameId))}&first=30${data.language ? `&language=${data.language}` : ""}`);
    const db = await admin();
    const { data: mons } = await db.from("live_monitors").select("input,channel_title").eq("user_id", context.userId).is("archived_at", null);
    const watched = new Set((mons ?? []).flatMap((m) => [String(m.channel_title ?? "").toLowerCase(), String(m.input ?? "").toLowerCase().replace(/.*twitch\.tv\//, "").replace(/\/.*/, "")]));
    return (s.data ?? []).map((x) => ({ login: String(x["user_login"]), name: String(x["user_name"]), viewers: Number(x["viewer_count"] ?? 0), title: String(x["title"] ?? "").slice(0, 140), language: String(x["language"] ?? ""), started_at: String(x["started_at"] ?? "") }))
      .filter((x) => !watched.has(x.login.toLowerCase()) && !watched.has(x.name.toLowerCase()));
  });
