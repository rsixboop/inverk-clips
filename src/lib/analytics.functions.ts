import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getAnalytics = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30)]) }).parse(d))
  .handler(async ({ data, context }) => {
    const { analyticsFor } = await import("@/server/analytics.server");
    return analyticsFor(context.userId, data.days);
  });
