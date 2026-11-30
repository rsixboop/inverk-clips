// "Оформление" (style builder): owner presets for packaged clips, live preview samples and real test renders.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { sanitizeStyle, sanitizeStyleConfig, type PackStyle, type StyleConfig } from "@/lib/pack-style";

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export type StyleSample = {
  job_id: string; channel: string | null; category_id: string | null; category: string | null;
  frame: string | null; cam: [number, number, number, number] | null; game: [number, number, number, number]; fx: number;
  title: string[]; badge: string | null; words: string[];
};

export const styleGet = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(async ({ context }): Promise<{
  config: StyleConfig; categories: { id: string; name: string }[]; samples: StyleSample[]; agent: { version: string | null; fonts: boolean; online: boolean };
}> => {
  const db = await admin(); const uid = context.userId;
  const { data: row } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "pack_style").maybeSingle();
  const { getCategories } = await import("@/server/categorize.server");
  const categories = (await getCategories(uid)).map((c) => ({ id: c.id, name: c.name }));
  // Samples = recently packaged clips: their detected webcam/game boxes, hook title, badge and a real frame.
  const { data: packs } = await db.from("provider_configs").select("settings,updated_at").eq("user_id", uid).like("provider", "pack:%")
    .eq("settings->>state", "done").order("updated_at", { ascending: false }).limit(10);
  const rows = (packs ?? []).map((p) => p.settings as { src_job: string; layout?: { cam: StyleSample["cam"]; game: StyleSample["game"]; fx: number }; title?: string[]; badge?: string });
  const ids = rows.map((r) => r.src_job);
  const [{ data: jobs }, { data: cas }, { data: hls }] = await Promise.all([
    ids.length ? db.from("jobs").select("id,plan").in("id", ids) : Promise.resolve({ data: [] as { id: string; plan: unknown }[] }),
    ids.length ? db.from("clip_analysis").select("job_id,frames,words").in("job_id", ids) : Promise.resolve({ data: [] as { job_id: string; frames: unknown; words: unknown }[] }),
    ids.length ? db.from("live_highlights").select("job_id,monitor_id").in("job_id", ids) : Promise.resolve({ data: [] as { job_id: string; monitor_id: string }[] }),
  ]);
  const monIds = [...new Set((hls ?? []).map((h) => h.monitor_id))];
  const { data: mons } = monIds.length ? await db.from("live_monitors").select("id,channel_title,input").in("id", monIds) : { data: [] };
  const samples: StyleSample[] = rows.map((r) => {
    const plan = (jobs ?? []).find((j) => j.id === r.src_job)?.plan as { category?: { id?: string | null; name?: string | null } | null } | null;
    const ca = (cas ?? []).find((c) => c.job_id === r.src_job);
    const frames = Array.isArray(ca?.frames) ? (ca!.frames as { jpeg?: string }[]).filter((f) => typeof f.jpeg === "string") : [];
    const words = Array.isArray(ca?.words) ? (ca!.words as { word?: string; text?: string }[]).map((w) => String(w.word ?? w.text ?? "").trim()).filter(Boolean).slice(0, 12) : [];
    const h = (hls ?? []).find((x) => x.job_id === r.src_job); const m = (mons ?? []).find((x) => x.id === h?.monitor_id);
    return {
      job_id: r.src_job, channel: m ? (m.channel_title || m.input) : null, category_id: plan?.category?.id ?? null, category: plan?.category?.name ?? null,
      frame: frames[Math.floor(frames.length / 2)]?.jpeg ?? null, cam: r.layout?.cam ?? null, game: r.layout?.game ?? [0, 0, 1, 1], fx: r.layout?.fx ?? 0.5,
      title: r.title?.length ? r.title : ["ЗАГОЛОВОК КЛИПА", "ВТОРАЯ СТРОКА"], badge: r.badge ?? (m ? `twitch.tv/${String(m.channel_title ?? "").toLowerCase()}` : null), words,
    };
  }).filter((s) => s.frame);
  const { data: agent } = await db.from("vps_agents").select("agent_version,last_seen_at,info").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
  return {
    config: sanitizeStyleConfig(row?.settings), categories, samples,
    agent: { version: agent?.agent_version ?? null, fonts: (agent?.info as { fonts?: boolean } | null)?.fonts === true, online: Boolean(agent?.last_seen_at && Date.now() - Date.parse(agent.last_seen_at) < 90_000) },
  };
});

export const styleSave = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ config: z.unknown() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const config = sanitizeStyleConfig(data.config);
    const { error } = await db.from("provider_configs").upsert({ user_id: context.userId, provider: "pack_style", settings: config as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
    if (error) throw new Error(error.message);
    return { config };
  });

/** Real render of an already packaged clip with an unsaved style → preview MP4 (no job, never posted). */
export const styleTestRender = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ jobId: z.string().uuid(), style: z.unknown(), title: z.array(z.string().max(40)).max(2).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin(); const uid = context.userId;
    const style: PackStyle = sanitizeStyle(data.style);
    const { data: pr } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", `pack:${data.jobId}`).maybeSingle();
    const s = pr?.settings as { state?: string; layout?: { cam: unknown; game: unknown; fx: number }; src_kind?: "master" | "vertical"; title?: string[]; badge?: string; trim?: { start: number; end: number | null } } | null;
    if (!s || s.state !== "done" || !s.layout) throw new Error("Этот клип ещё не упакован");
    const { data: job } = await db.from("jobs").select("id,output_path,target_seconds").eq("id", data.jobId).eq("user_id", uid).maybeSingle();
    if (!job?.output_path) throw new Error("Клип не найден");
    const { data: agent } = await db.from("vps_agents").select("id,agent_version,last_seen_at,info").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
    if (!agent || !agent.last_seen_at || Date.now() - Date.parse(agent.last_seen_at) > 90_000) throw new Error("VPS не на связи");
    const info = (agent.info ?? {}) as { libass?: boolean; fonts?: boolean };
    if (info.libass === false) throw new Error("На VPS нет libass — субтитры не отрисовать");
    const { data: ca } = await db.from("clip_analysis").select("words").eq("job_id", job.id).eq("user_id", uid).not("words", "is", null).limit(1).maybeSingle();
    const { normalizeWords, titleLines } = await import("@/lib/pack-captions");
    const { packAss } = await import("@/server/pack.server");
    const title = data.title?.length ? titleLines(data.title) : (s.title ?? []);
    const { agentSupportsTrim } = await import("@/lib/vps-ops");
    const { shiftWords } = await import("@/lib/pack-trim");
    const tr = s.trim && agentSupportsTrim(agent.agent_version) && (s.trim.start > 0 || s.trim.end != null) ? s.trim : null;
    const words = normalizeWords(ca?.words);
    const ass = packAss({ words: tr ? shiftWords(words, tr) : words, cam: Boolean(s.layout.cam), title, badge: s.badge, brandFont: info.fonts === true, style, clipEnd: (tr?.end ?? Number(job.target_seconds) + 5) - (tr?.start ?? 0) });
    // Keep only a handful of previews around.
    const { data: old } = await db.storage.from("outputs").list(`${uid}/preview`, { limit: 100, sortBy: { column: "created_at", order: "desc" } });
    const stale = (old ?? []).slice(5).map((o) => `${uid}/preview/${o.name}`);
    if (stale.length) await db.storage.from("outputs").remove(stale);
    const out = `${uid}/preview/${job.id}-${Date.now()}.mp4`;
    const src = s.src_kind === "master" ? job.output_path.replace(/\.mp4$/i, "") + ".master.mp4" : job.output_path;
    const { data: down } = await db.storage.from("outputs").createSignedUrl(src, 7200);
    const { data: up } = await db.storage.from("outputs").createSignedUploadUrl(out, { upsert: true });
    if (!down || !up) throw new Error("Не удалось подписать ссылки хранилища");
    const idem_key = `packprev:${job.id}:${Date.now()}`;
    const { data: cmd, error } = await db.from("vps_commands").insert({ user_id: uid, agent_id: agent.id, op: "pack.render", idem_key, args: {
      src_url: down.signedUrl, src_kind: s.src_kind ?? "vertical", cam: s.layout.cam, game: s.layout.game, game_fx: s.layout.fx, ass, upload_url: up.signedUrl,
      ...(tr ? { trim_start: tr.start, ...(tr.end != null ? { trim_dur: Math.round((tr.end - tr.start) * 10) / 10 } : {}) } : {}),
    } as never }).select("id").single();
    if (error || !cmd) throw new Error(error?.message ?? "Команда не создана");
    return { cmdId: cmd.id, path: out };
  });

export const styleTestStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ cmdId: z.string().uuid(), path: z.string().max(300) }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin(); const uid = context.userId;
    if (!data.path.startsWith(`${uid}/preview/`)) throw new Error("bad path");
    const { data: cmd } = await db.from("vps_commands").select("status,error,result").eq("id", data.cmdId).eq("user_id", uid).maybeSingle();
    if (!cmd) throw new Error("Команда не найдена");
    if (cmd.status === "failed") return { state: "failed" as const, error: String(cmd.error ?? "ошибка рендера").slice(0, 300) };
    if (cmd.status !== "done") return { state: "pending" as const };
    const { data: url } = await db.storage.from("outputs").createSignedUrl(data.path, 3600);
    return url ? { state: "done" as const, url: url.signedUrl } : { state: "failed" as const, error: "файл превью не найден" };
  });
