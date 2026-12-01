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
    // Preview of what each YouTube channel takes next: the same ranked pool the uploader uses, minus clips already on
    // YouTube or deleted on TikTok. Titles = the package's burned-in hook, else the TikTok caption's first line.
    const ytNext: Record<string, { job_id: string; title: string }[]> = {};
    if (yt.enabled && Object.keys(yt.channels).length) {
      const { packedPool } = await import("@/server/autopost.server");
      const { all } = await packedPool(db, uid);
      const used = new Set((await ytLedger(db, uid)).flatMap((l) => [l.job_id, l.src]));
      const { data: removed } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "autopost:%").eq("settings->>state", "removed");
      for (const r of removed ?? []) { const x = r.settings as { job_id?: string; src_job?: string }; if (x.job_id) used.add(x.job_id); if (x.src_job) used.add(x.src_job); }
      const srcs = all.map((p) => p.src);
      const { data: packs } = srcs.length ? await db.from("provider_configs").select("provider,settings").eq("user_id", uid).in("provider", srcs.map((x) => `pack:${x}`)) : { data: [] };
      const titleOf = new Map((packs ?? []).map((p) => [p.provider.slice(5), ((p.settings as { title?: string[] }).title ?? []).join(" ").trim()]));
      const { data: caps } = all.length ? await db.from("jobs").select("id,caption").in("id", all.map((p) => p.job_id)) : { data: [] };
      const capOf = new Map((caps ?? []).map((j) => [j.id as string, String(j.caption ?? "").split("\n")[0]!.trim()]));
      for (const [cid, rule] of Object.entries(yt.channels)) {
        ytNext[cid] = all.filter((p) => p.category && rule.categories.includes(p.category) && !used.has(p.job_id) && !used.has(p.src))
          .slice(0, 30).map((p) => { used.add(p.job_id); return { job_id: p.job_id, title: titleOf.get(p.src) || capOf.get(p.job_id) || "Готовый клип" }; });
      }
    }
    return {
      items: buildCalendar({ posts, tiktokNames, uploads, ytNames, ytRules: yt.channels, ytEnabled: yt.enabled, ytNext, from: Date.parse(data.from), to: Date.parse(data.to), now, tzOffsetMin: tzOffsetMinutes(new Date(now)) }),
      accounts: [...Object.values(tiktokNames).map((n) => ({ platform: "tiktok" as const, name: n })), ...Object.values(ytNames).map((n) => ({ platform: "youtube" as const, name: n }))],
    };
  });
