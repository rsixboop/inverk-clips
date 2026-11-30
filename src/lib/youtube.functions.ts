import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { sanitizeYoutube } from "@/lib/youtube";

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }
async function agentOf(uid: string) {
  const db = await admin();
  const { data } = await db.from("vps_agents").select("id,agent_version,last_seen_at,info").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

export const getYoutubeState = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const db = await admin(); const uid = context.userId;
  const { getYoutube, ytLedger } = await import("@/server/youtube.server");
  const { getCategoriesRow } = await import("@/server/categorize.server");
  const agent = await agentOf(uid);
  const { data: mirror } = agent ? await db.from("vps_mirror").select("kind,row_key,data,updated_at").eq("agent_id", agent.id).in("kind", ["youtube:auth", "youtube:channels", "youtube:videos"]).limit(1000) : { data: [] };
  const rows = mirror ?? [];
  const ledger = (await ytLedger(db, uid)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40);
  const info = (agent?.info ?? {}) as { youtube_client?: boolean; youtube_channels?: number };
  return {
    settings: await getYoutube(db, uid),
    agent: agent ? { id: agent.id, version: agent.agent_version, client: info.youtube_client === true } : null,
    auth: (rows.find((r) => r.kind === "youtube:auth")?.data ?? null) as { status?: string; user_code?: string; verification_url?: string; expires_at?: string; error?: string; title?: string } | null,
    authAt: rows.find((r) => r.kind === "youtube:auth")?.updated_at ?? null,
    channels: rows.filter((r) => r.kind === "youtube:channels").map((r) => ({ id: r.row_key, ...(r.data as { title?: string; subscribers?: number; views?: number; videos?: number; error?: string | null }) })),
    videos: Object.fromEntries(rows.filter((r) => r.kind === "youtube:videos").map((r) => [r.row_key, r.data as { views?: number; likes?: number; privacy?: string }])),
    ledger,
    categories: (await getCategoriesRow(uid)).items.map((c) => ({ id: c.id, name: c.name })),
  };
});

export const saveYoutubeSettings = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => sanitizeYoutube(d))
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { getYoutube, saveYoutube } = await import("@/server/youtube.server");
    const cur = await getYoutube(db, context.userId);
    const { last_run, last_note, packs_day, packs_today } = cur; // server-owned bookkeeping is never overwritten by the form
    await saveYoutube(db, context.userId, { enabled: data.enabled, privacy: data.privacy, channels: data.channels, ...(last_run ? { last_run } : {}), ...(last_note ? { last_note } : {}), ...(packs_day ? { packs_day, packs_today: packs_today ?? 0 } : {}) });
    return { ok: true };
  });

/** connect / refresh / disconnect a channel: allowlisted VPS commands (agent 1.11). */
export const youtubeCommand = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ op: z.enum(["youtube.connect", "youtube.refresh", "youtube.disconnect"]), channel_id: z.string().regex(/^UC[\w-]{22}$/).optional() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin(); const agent = await agentOf(context.userId);
    const { agentSupportsYoutube, parseOp } = await import("@/lib/vps-ops");
    if (!agent) throw new Error("VPS не подключён");
    if (!agentSupportsYoutube(agent.agent_version)) throw new Error("Нужен агент VPS 1.11 — обновите агент");
    const v = parseOp(data.op, data.op === "youtube.disconnect" ? { channel_id: data.channel_id } : {});
    const bucket = Math.floor(Date.now() / 30_000); // a double click never starts two device flows
    const { error } = await db.from("vps_commands").upsert({ user_id: context.userId, agent_id: agent.id, op: v.op, args: v.args as never, idem_key: `${v.op}:${agent.id}:${data.channel_id ?? ""}:${bucket}` }, { onConflict: "user_id,idem_key", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const runYoutubeNow = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { runYoutube } = await import("@/server/youtube.server");
  return { note: await runYoutube(await admin(), context.userId, true) };
});
