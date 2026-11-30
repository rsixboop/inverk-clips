import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type ClipPoster = { kind: "sheet"; url: string; tile: number; picked: boolean } | { kind: "image"; url: string } | null;

/** Cover for a library card: a contact-sheet tile for packaged clips (AI-picked cover when the safety check chose one,
 *  else the tile at the peak), else the analysis frame nearest the peak. Loaded lazily per visible card. */
export const getClipPoster = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ jobId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<ClipPoster> => {
    const uid = context.userId;
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { data: job } = await db.from("jobs").select("id,output_path,plan,target_seconds,finished_at").eq("id", data.jobId).eq("user_id", uid).maybeSingle();
    if (!job) return null;
    const { peakOffset } = await import("@/lib/pack-trim");
    const { nearestFrame, tileForTime } = await import("@/lib/poster");
    const plan = (job.plan ?? {}) as { packaged_from?: string; pack?: { duration?: number } };
    const src = plan.packaged_from ?? job.id;
    const { data: h } = await db.from("live_highlights").select("trigger,start_at,peak_at").eq("job_id", src).eq("user_id", uid).limit(1).maybeSingle();
    const peak = h ? peakOffset(h) : null;
    if (plan.packaged_from && job.output_path) {
      const { sheetPath } = await import("@/lib/pack-captions");
      const { data: s } = await db.storage.from("outputs").createSignedUrl(sheetPath(job.output_path), 3600);
      if (s?.signedUrl) {
        const { getSafety, coverFresh } = await import("@/server/safety.server");
        const v = await getSafety(db, uid, job.id);
        if (coverFresh(v, job.finished_at)) return { kind: "sheet", url: s.signedUrl, tile: v.cover, picked: true };
        const { data: pr } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", `pack:${src}`).maybeSingle();
        const trim = (pr?.settings as { trim?: { start: number; end: number | null } } | null)?.trim;
        const dur = plan.pack?.duration ?? ((trim?.end ?? Number(job.target_seconds) + 5) - (trim?.start ?? 0));
        return { kind: "sheet", url: s.signedUrl, tile: tileForTime(peak != null ? peak - (trim?.start ?? 0) : dur * 0.4, dur), picked: false };
      }
    }
    const { data: ca } = await db.from("clip_analysis").select("frames").eq("job_id", src).eq("user_id", uid).not("frames", "is", null).limit(1).maybeSingle();
    const frames = Array.isArray(ca?.frames) ? (ca!.frames as { second?: number; jpeg?: string }[]).filter((f) => typeof f.jpeg === "string" && f.jpeg.startsWith("data:image/")) : [];
    const f = nearestFrame(frames, peak);
    return f?.jpeg ? { kind: "image", url: f.jpeg } : null;
  });
