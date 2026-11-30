// Owner clip feed (TikTok-style, with 👍/👎). Lists raw live clips (not packaged copies) newest first.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export type FeedItem = {
  id: string; channel: string | null; category: string | null; reason: string | null; trigger: string | null;
  score: number | null; chatters: number | null; at: string; rating: 1 | -1 | null; packed: boolean;
};

const listSchema = z.object({ filter: z.enum(["unrated", "liked", "disliked", "all"]), days: z.number().int().min(1).max(30) });

export const feedList = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => listSchema.parse(d))
  .handler(async ({ data, context }): Promise<{ items: FeedItem[]; counts: { unrated: number; liked: number; disliked: number } }> => {
    const db = await admin(); const uid = context.userId;
    const since = new Date(Date.now() - data.days * 86_400_000).toISOString();
    const { data: jobs } = await db.from("jobs").select("id,plan,created_at,finished_at").eq("user_id", uid).eq("route", "live")
      .in("status", ["completed", "succeeded"]).not("output_path", "is", null).is("plan->>packaged_from", null)
      .gte("created_at", since).order("created_at", { ascending: false }).limit(400);
    const ids = (jobs ?? []).map((j) => j.id);
    const { data: hls } = ids.length ? await db.from("live_highlights").select("job_id,monitor_id,trigger,score,chatters,reason").in("job_id", ids).eq("status", "done") : { data: [] };
    const hl = new Map((hls ?? []).map((h) => [h.job_id as string, h]));
    const { data: mons } = await db.from("live_monitors").select("id,channel_title,input,archived_at").eq("user_id", uid);
    const mon = new Map((mons ?? []).map((m) => [m.id, m.channel_title || m.input]));
    const archived = new Set((mons ?? []).filter((m) => m.archived_at).map((m) => m.id)); // removed streamers leave the feed
    const { getRatings } = await import("@/server/ratings.server");
    const ratings = await getRatings(db, uid, ids);
    const { data: packs } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "pack:%").limit(3000);
    const packed = new Set((packs ?? []).map((p) => (p.settings as { src_job?: string }).src_job ?? ""));
    // Folder imports have no highlight; the feed is for stream moments only.
    const all: FeedItem[] = (jobs ?? []).flatMap((j) => {
      const h = hl.get(j.id); if (!h || archived.has(h.monitor_id as string)) return [];
      const cat = (j.plan as { category?: { name?: string | null } | null } | null)?.category?.name ?? null;
      return [{ id: j.id, channel: mon.get(h.monitor_id as string) ?? null, category: cat, reason: (h.reason as string | null) ?? null, trigger: (h.trigger as string | null) ?? null,
        score: h.score == null ? null : Number(h.score), chatters: (h.chatters as number | null) ?? null, at: j.finished_at ?? j.created_at,
        rating: ratings.get(j.id)?.v ?? null, packed: packed.has(j.id) }];
    });
    const counts = { unrated: all.filter((i) => !i.rating).length, liked: all.filter((i) => i.rating === 1).length, disliked: all.filter((i) => i.rating === -1).length };
    const items = all.filter((i) => data.filter === "all" ? true : data.filter === "unrated" ? !i.rating : data.filter === "liked" ? i.rating === 1 : i.rating === -1);
    return { items: items.slice(0, 120), counts };
  });

export const rateClip = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: unknown) => z.object({ jobId: z.string().uuid(), v: z.union([z.literal(1), z.literal(-1), z.literal(0)]) }).parse(d))
  .handler(async ({ data, context }) => {
    const db = await admin(); const uid = context.userId;
    const { data: job } = await db.from("jobs").select("id,route").eq("id", data.jobId).eq("user_id", uid).maybeSingle();
    if (!job || job.route !== "live") throw new Error("Клип не найден");
    const { data: h } = await db.from("live_highlights").select("reason,monitor_id").eq("job_id", data.jobId).maybeSingle();
    const { data: m } = h?.monitor_id ? await db.from("live_monitors").select("channel_title,input").eq("id", h.monitor_id).maybeSingle() : { data: null };
    const { setRating } = await import("@/server/ratings.server");
    await setRating(db, uid, data.jobId, data.v, { reason: (h?.reason as string | null) ?? null, channel: m ? (m.channel_title || m.input) : null });
    return { ok: true };
  });
