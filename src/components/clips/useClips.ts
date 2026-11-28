import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Job } from "@/hooks/use-jobs";
import { READY } from "@/lib/job-meta";

export type ClipSource = "live" | "folder" | "render" | "pack";
export type Clip = {
  job: Job;
  source: ClipSource;
  channel: string | null;
  platform: string | null;
  title: string;
  reason: string | null;
  trigger: string | null;
  chatters: number | null;
  at: string;
  category: { id: string | null; name: string | null; source: string; confidence: number } | null;
};

export type Monitor = { id: string; channel_title: string | null; input: string; platform: string };

export function useMonitors() {
  return useQuery({ queryKey: ["live-monitors"], refetchInterval: 5000, refetchIntervalInBackground: true, queryFn: async () =>
    (await supabase.from("live_monitors").select("*").order("created_at", { ascending: false })).data ?? [] });
}

/** Highlights that became clips (job_id set) — used to attach channel/reason to ready jobs. */
function useClipHighlights() {
  return useQuery({ queryKey: ["clip-highlights"], refetchInterval: 30000, queryFn: async () =>
    (await supabase.from("live_highlights").select("id,monitor_id,job_id,trigger,reason,detail,chatters,peak_at").not("job_id", "is", null).order("created_at", { ascending: false }).limit(300)).data ?? [] });
}

const LOCAL_PREFIX = "Кандидат из папки · ";

/** Every ready MP4 in one list: live highlights, folder candidates and rendered videos (newest first). */
/** Ready jobs only, separate from the 50-job pipeline list so older clips are not cut off. */
function useReadyJobs() {
  return useQuery({ queryKey: ["jobs", "ready"], refetchInterval: 20000, queryFn: async () => {
    const { data, error } = await supabase.from("jobs").select("*").in("status", READY).not("output_path", "is", null).order("created_at", { ascending: false }).limit(300);
    if (error) throw error;
    return data as Job[];
  } });
}

export function useClips() {
  const jobs = useReadyJobs();
  const hl = useClipHighlights().data ?? [];
  const monitors = (useMonitors().data ?? []) as Monitor[];
  const clips = useMemo<Clip[]>(() => {
    const byJob = new Map(hl.map((h) => [h.job_id as string, h]));
    const byHl = new Map(hl.map((h) => [h.id as string, h]));
    const byMon = new Map(monitors.map((m) => [m.id, m]));
    return (jobs.data ?? []).map((j) => {
      const plan = (j.plan ?? {}) as unknown as { packaged_from?: string; live?: { highlight_id?: string } | null; category?: Clip["category"] };
      const h = byJob.get(j.id) ?? (plan.packaged_from && plan.live?.highlight_id ? byHl.get(plan.live.highlight_id) : undefined);
      const m = h ? byMon.get(h.monitor_id) : undefined;
      const folder = j.route === "live" && !h && (j.prompt ?? "").startsWith(LOCAL_PREFIX);
      const source: ClipSource = plan.packaged_from ? "pack" : j.route === "live" ? (folder ? "folder" : "live") : "render";
      const channel = m ? (m.channel_title || m.input) : folder ? (j.prompt.slice(LOCAL_PREFIX.length).split(" · ")[0] ?? null) : null;
      const planTitle = (j.plan as unknown as { title?: string } | null)?.title;
      const title = planTitle || (source === "render" ? j.prompt : `${channel ?? "Эфир"} · ${new Date(h?.peak_at ?? j.created_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`);
      return {
        job: j, source, channel, platform: m?.platform ?? null, title,
        reason: h?.reason ?? h?.detail ?? null, trigger: h?.trigger ?? null, chatters: h?.chatters ?? null,
        at: j.finished_at ?? j.created_at, category: plan.category ?? null,
      };
    }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [jobs.data, hl, monitors]);
  return { clips, loading: jobs.isLoading };
}

export type PackInfo = { src_job: string; state: string; out_job?: string | undefined; note?: string | undefined; error?: string | undefined };
