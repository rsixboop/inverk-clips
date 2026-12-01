import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getAnalytics = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30)]) }).parse(d))
  .handler(async ({ data, context }) => {
    const { analyticsFor } = await import("@/server/analytics.server");
    return analyticsFor(context.userId, data.days);
  });

/** "Обновить просмотры": ask the VPS for fresh Buffer (TikTok) and YouTube numbers. Buffer reads stay rate limited
 *  (one refresh per 10 min, same bucket as everywhere else); YouTube stats are cheap (one per 2 min). */
export const refreshReach = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { data: a } = await db.from("vps_agents").select("id,agent_version").eq("user_id", context.userId).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
  if (!a) throw new Error("VPS не подключён");
  const { agentSupportsYoutube } = await import("@/lib/vps-ops");
  const rows = [{ user_id: context.userId, agent_id: a.id, op: "buffer.refresh", args: {} as never, idem_key: `buffer.refresh:${a.id}:${Math.floor(Date.now() / 600_000)}` },
    ...(agentSupportsYoutube(a.agent_version) ? [{ user_id: context.userId, agent_id: a.id, op: "youtube.refresh", args: {} as never, idem_key: `youtube.refresh:${a.id}:${Math.floor(Date.now() / 120_000)}` }] : [])];
  const { error } = await db.from("vps_commands").upsert(rows, { onConflict: "user_id,idem_key", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
  (await import("@/server/analytics.server")).dropAnalyticsCache(context.userId);
  return { ok: true };
});
