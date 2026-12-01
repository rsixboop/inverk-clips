import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getCalendar = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ from: z.string().datetime(), to: z.string().datetime() }).parse(d))
  .handler(async ({ data, context }) => {
    const uid = context.userId;
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { buildCalendar } = await import("@/lib/calendar");
    const { tzOffsetMinutes } = await import("@/lib/autopost");
    const { getYoutube, ytLedger } = await import("@/server/youtube.server");
    const { data: agent } = await db.from("vps_agents").select("id").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
    const { data: mirror } = agent ? await db.from("vps_mirror").select("kind,row_key,data").eq("agent_id", agent.id).in("kind", ["buffer:posts", "buffer:channels", "youtube:channels", "youtube:videos"]).limit(3000) : { data: [] };
    const rows = mirror ?? [];
    const metric = (d: { metrics?: { type?: string; value?: number }[] }, t: string) => Number(d.metrics?.find((x) => x.type === t)?.value ?? 0) || 0;
    const tiktokNames = Object.fromEntries(rows.filter((r) => r.kind === "buffer:channels" && (r.data as { service?: string }).service === "tiktok").map((r) => [r.row_key, String((r.data as { name?: string }).name ?? r.row_key)]));
    const ytNames = Object.fromEntries(rows.filter((r) => r.kind === "youtube:channels").map((r) => [r.row_key, String((r.data as { title?: string }).title ?? r.row_key)]));
    const vids = new Map(rows.filter((r) => r.kind === "youtube:videos").map((r) => [r.row_key, r.data as { privacy?: string; views?: number }]));
    const posts = rows.filter((r) => r.kind === "buffer:posts" && tiktokNames[(r.data as { channel?: string }).channel ?? ""]).map((r) => {
      const d = r.data as { channel?: string; status?: string; due_at?: string; sent_at?: string; text?: string; external_link?: string; tiktok_gone?: boolean; error?: string; metrics?: { type?: string; value?: number }[] };
      return { id: r.row_key, channel: d.channel ?? "", status: d.status ?? "", due_at: d.due_at ?? null, sent_at: d.sent_at ?? null, text: d.text ?? "", link: d.external_link ?? null, views: metric(d, "views"), gone: d.tiktok_gone === true, error: d.error ?? null };
    });
    const uploads = (await ytLedger(db, uid)).map((l) => { const v = l.video_id ? vids.get(l.video_id) : undefined;
      return { id: l.job_id, channel: l.channel, at: l.at, title: l.title ?? "", url: l.url ?? null, privacy: v?.privacy ?? null, views: v?.views ?? null, state: l.state }; });
    const yt = await getYoutube(db, uid);
    const now = Date.now();
    return {
      items: buildCalendar({ posts, tiktokNames, uploads, ytNames, ytRules: yt.channels, ytEnabled: yt.enabled, from: Date.parse(data.from), to: Date.parse(data.to), now, tzOffsetMin: tzOffsetMinutes(new Date(now)) }),
      accounts: [...Object.values(tiktokNames).map((n) => ({ platform: "tiktok" as const, name: n })), ...Object.values(ytNames).map((n) => ({ platform: "youtube" as const, name: n }))],
    };
  });
