import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseLiveInput } from "@/lib/live-detect";
import { parsePublicUrl } from "@/lib/url-guard";

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export const liveStatus = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(async () => {
  const { youtubeConfigured, twitchHelixConfigured } = await import("@/server/live.server");
  return { youtube: youtubeConfigured(), twitchHelix: twitchHelixConfigured() };
});

const addSchema = z.object({ input: z.string().min(2).max(300), media_mode: z.enum(["timestamp_only", "recorder", "recording_url"]), recording_url: z.string().max(1000).optional(), rights: z.boolean() });
export const addMonitor = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => addSchema.parse(d))
  .handler(async ({ data, context }) => {
    const p = parseLiveInput(data.input); if (!p) throw new Error("Нужен YouTube канал/@handle/ссылка на эфир или twitch.tv/<канал>");
    if (data.media_mode !== "timestamp_only" && !data.rights) throw new Error("Запись медиа только для своих каналов или с разрешением правообладателя — подтвердите права");
    let recording_url: string | null = null;
    if (data.media_mode === "recording_url") { if (!data.recording_url) throw new Error("Укажите ссылку на свою запись/поток"); recording_url = parsePublicUrl(data.recording_url).toString(); }
    const db = await admin();
    const { data: row, error } = await db.from("live_monitors").insert({ user_id: context.userId, platform: p.platform, input: data.input.trim(), media_mode: data.media_mode, recording_url, rights_confirmed: data.rights,
      status: "resolving", channel_id: p.platform === "twitch" ? p.login : null }).select("id").single();
    if (error) throw new Error(error.message);
    return row;
  });

/** Switch an existing monitor's media mode in place; peaks already found stay as they are. */
export const setMediaMode = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), media_mode: z.enum(["timestamp_only", "recorder"]), rights: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    if (data.media_mode === "recorder" && !data.rights) throw new Error("Запись только для своего эфира или с разрешением правообладателя — подтвердите права");
    const { error } = await (await admin()).from("live_monitors").update({ media_mode: data.media_mode, ...(data.media_mode === "recorder" ? { rights_confirmed: true } : {}) })
      .eq("id", data.id).eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const monitorAction = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ id: z.string().uuid(), action: z.enum(["start", "stop", "archive"]) }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin();
    // "Delete" archives: a hard delete is blocked by recorded streams and would cascade away the channel's clips history.
    if (data.action === "archive") {
      const { data: row, error } = await db.from("live_monitors").update({ enabled: false, status: "stopped", archived_at: new Date().toISOString(), stopped_at: new Date().toISOString(), lease: null, lease_until: null, status_detail: "Удалён пользователем" })
        .eq("id", data.id).eq("user_id", context.userId).is("archived_at", null).select("id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!row) throw new Error("Канал не найден или уже удалён");
      return { ok: true };
    }
    const patch = data.action === "stop" ? { enabled: false, status: "stopped", stopped_at: new Date().toISOString(), lease: null, lease_until: null, status_detail: "Остановлено пользователем" }
      : { enabled: true, observation: "unknown", status: "resolving", status_detail: "Запуск…", live_chat_id: null, page_token: null, next_poll_at: new Date().toISOString(), stopped_at: null, lease: null, lease_until: null };
    const { error } = await db.from("live_monitors").update(patch).eq("id", data.id).eq("user_id", context.userId).is("archived_at", null);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Foreground tick (open tab): advances the caller's due monitors; the cron drains everyone on the published app. */
export const tickLive = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { drainLive } = await import("@/server/live.server");
  return { processed: await drainLive(15_000, context.userId) };
});

export const createWorkerToken = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const bytes = crypto.getRandomValues(new Uint8Array(32)); const token = "lrw_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const { hashToken } = await import("@/server/live-worker.server");
  const { error } = await (await admin()).from("live_workers").insert({ user_id: context.userId, token_hash: await hashToken(token) });
  if (error) throw new Error(error.message);
  return { token }; // shown once; only the hash is stored
});

export const createPhilClipToken = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const token = "phc_" + Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  const { hashToken } = await import("@/server/live-worker.server");
  const { error } = await (await admin()).from("live_workers").insert({ user_id: context.userId, label: "phil-read", token_hash: await hashToken(token) });
  if (error) throw new Error(error.message);
  return { token };
});

export const highlightUrl = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: h } = await context.supabase.from("live_highlights").select("output_path").eq("id", data.id).maybeSingle();
    if (!h?.output_path) throw new Error("Клип ещё не готов");
    const { data: s, error } = await (await admin()).storage.from("outputs").createSignedUrl(h.output_path, 3600, { download: true });
    if (error) throw new Error(error.message);
    return { url: s.signedUrl };
  });

// "Следить и клипать вкладку": the user's own Chrome tab capture uploads cut highlights for a monitor.
const CLAIMABLE = ["timestamp_only", "awaiting_media"];
export const captureClaim = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { data: h } = await db.from("live_highlights").select("id,status,attempts").eq("id", data.id).eq("user_id", context.userId).maybeSingle();
    if (!h || !CLAIMABLE.includes(h.status)) return { skip: h?.status ?? "missing" }; // dedup: done/claimed elsewhere
    const claim = crypto.randomUUID(), path = `${context.userId}/live/${h.id}.mp4`;
    const { data: ok } = await db.from("live_highlights").update({ status: "claimed", claim, claim_until: new Date(Date.now() + 10 * 60_000).toISOString(), attempts: h.attempts + 1, output_path: path, detail: "вкладка Chrome: загрузка клипа" })
      .eq("id", h.id).eq("status", h.status).select("id").maybeSingle();
    if (!ok) return { skip: "claimed" };
    const { data: up, error } = await db.storage.from("outputs").createSignedUploadUrl(path, { upsert: true });
    if (error || !up) { await db.from("live_highlights").update({ status: h.status, claim: null }).eq("id", h.id); throw new Error(error?.message ?? "upload url"); }
    return { claim, path, token: up.token, prev: h.status };
  });

export const captureFinish = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), claim: z.string().uuid(), ok: z.boolean(), prev: z.enum(["timestamp_only", "awaiting_media"]), duration_s: z.number().min(0).max(600).optional(), error: z.string().max(300).optional(), final: z.boolean().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { data: h } = await db.from("live_highlights").select("*").eq("id", data.id).eq("user_id", context.userId).eq("claim", data.claim).eq("status", "claimed").maybeSingle();
    if (!h) throw new Error("Клип уже обработан другим процессом");
    if (!data.ok) {
      await db.from("live_highlights").update({ status: data.final ? "unavailable" : data.prev, claim: null, claim_until: null, detail: `вкладка Chrome: ${data.error ?? "ошибка"}` }).eq("id", h.id);
      return { ok: false };
    }
    const { finalizeHighlight } = await import("@/server/live-worker.server");
    const r = await finalizeHighlight(db, context.userId, h, "tab", data.duration_s);
    if ("error" in r) throw new Error(`Сервер отклонил MP4: ${r.error}`);
    return { ok: true, job_id: r.job_id };
  });

/** Revoke every recorder token of the caller (only hashes are stored; running recorders get 401 and ask for a new one). */
export const revokeWorkerTokens = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { data, error } = await (await admin()).from("live_workers").delete().eq("user_id", context.userId).select("id");
  if (error) throw new Error(error.message);
  return { revoked: data?.length ?? 0 };
});

export const candidateUrl = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: c } = await context.supabase.from("local_candidates").select("output_path").eq("id", data.id).maybeSingle();
    if (!c?.output_path) throw new Error("Клип ещё не готов");
    const { data: s, error } = await (await admin()).storage.from("outputs").createSignedUrl(c.output_path, 3600);
    if (error) throw new Error(error.message);
    return { url: s.signedUrl };
  });

export const describeClipFrames = createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>z.object({
    speech:z.string().max(16000).optional(),
    frames:z.array(z.object({second:z.number().finite().nonnegative(),jpeg:z.string().max(240000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)})).min(1).max(32),
  }).parse(input))
  .handler(async ({data})=>{
    const { describeFrames } = await import("@/server/clip-description.server");
    return describeFrames(data);
  });
