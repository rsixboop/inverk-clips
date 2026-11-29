import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, Film, Radio } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useJobs } from "@/hooks/use-jobs";
import { useVpsAgent } from "@/components/vps/useVps";
import { agentState, failedServices, type ServiceInfo } from "@/lib/vps-ops";
import { recorderHealth } from "@/lib/recorder-policy";
import { ClipCard } from "@/components/clips/ClipCard";
import { useClips, useMonitors } from "@/components/clips/useClips";
import { PageHeader, Panel, Stat, Pill, EmptyState, fmtAgo, type Tone } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";

const DAY = 86_400_000;
type Issue = { tone: Tone; text: string; to: "/sources" | "/control" | "/queue" | "/settings"; action: string };

/** Landing page: what is happening right now and what needs the owner — nothing else. */
export function Overview() {
  const { clips } = useClips();
  const monitors = useMonitors().data ?? [];
  const jobs = useJobs(true).data ?? [];
  const agent = useVpsAgent().data;
  const hl24 = useQuery({ queryKey: ["highlights-24h"], refetchInterval: 30000, queryFn: async () =>
    (await supabase.from("live_highlights").select("status,monitor_id,detail").gte("created_at", new Date(Date.now() - DAY).toISOString()).limit(2000)).data ?? [] }).data ?? [];
  const bufErr = useQuery({ queryKey: ["buffer-error", agent?.id], enabled: !!agent, refetchInterval: 60000, queryFn: async () =>
    (await supabase.from("vps_mirror").select("data,updated_at").eq("agent_id", agent!.id).eq("kind", "buffer:error").limit(1)).data?.[0] ?? null }).data;

  const watched = monitors.filter((m) => !m.archived_at && m.status !== "stopped");
  const onAir = watched.filter((m) => m.observation === "live");
  const clips24 = clips.filter((c) => Date.now() - Date.parse(c.at) < DAY);
  // Three different things used to be lumped together: channels without recording rights (expected), moments the
  // recorder's checks rejected (normal filtering) and moments lost because the recording itself had a hole (a problem).
  const lostRe = /Нет записи до|удалено из буфера|разрыв|Обрывок|ffmpeg|Command '/i;
  const tsOnly24 = hl24.filter((h) => h.status === "timestamp_only").length;
  const lost24 = hl24.filter((h) => h.status === "unavailable" && lostRe.test(String((h as { detail?: string | null }).detail ?? ""))).length;
  const doneOrCut24 = hl24.filter((h) => h.status === "done").length;
  const running = jobs.filter((j) => j.status === "running" || j.status === "queued");
  const review = jobs.filter((j) => j.status === "review");

  const issues = useMemo<Issue[]>(() => {
    const out: Issue[] = [];
    const vs = agentState(agent);
    if (vs === "stale") out.push({ tone: "warning", text: "VPS не на связи — публикация в TikTok и архив не обновляются.", to: "/control", action: "Открыть VPS" });
    const failed = agent ? failedServices(agent.services as Record<string, ServiceInfo>) : [];
    if (failed.length) out.push({ tone: "destructive", text: `На VPS упали службы: ${failed.join(", ")}.`, to: "/control", action: "Перезапустить" });
    const be = bufErr?.data as unknown as { error?: string; retry_at?: string } | undefined;
    if (be?.error) out.push({ tone: "warning", text: be.retry_at ? `Buffer: исчерпан лимит запросов до ${new Date(be.retry_at).toLocaleString("ru-RU")}.` : `Buffer: ${be.error}`, to: "/control", action: "TikTok" });
    for (const m of onAir) {
      if (m.media_mode === "recorder" && recorderHealth(m.recorder_state as never).heartbeat !== "fresh")
        out.push({ tone: "warning", text: `${m.channel_title || m.input} в эфире, но рекордер не на связи — моменты останутся без видео.`, to: "/sources", action: "Эфиры" });
    }
    for (const m of watched.filter((x) => x.status === "blocked")) out.push({ tone: "warning", text: `${m.channel_title || m.input}: ${m.status_detail ?? "наблюдение заблокировано"}`, to: "/sources", action: "Эфиры" });
    if (lost24 >= 5 && lost24 > doneOrCut24 * 0.25)
      out.push({ tone: "warning", text: `${lost24} моментов за сутки потеряно из‑за дыр в записи эфира на VPS (клипов сделано: ${doneOrCut24}).`, to: "/sources", action: "Эфиры" });
    if (tsOnly24 > 0) out.push({ tone: "muted", text: `${tsOnly24} моментов за сутки — с каналов без записи (режим «только таймкоды»). Это нормально, пока запись для них не включена.`, to: "/sources", action: "Эфиры" });
    const failedJobs = jobs.filter((j) => j.status === "failed" && Date.now() - Date.parse(j.updated_at) < 3 * DAY);
    if (failedJobs.length) out.push({ tone: "destructive", text: `Ошибки в роликах: ${failedJobs.length} за 3 дня.`, to: "/queue", action: "Ролики" });
    if (review.length) out.push({ tone: "warning", text: `Ждут вашей проверки: ${review.length}.`, to: "/queue", action: "Проверить" });
    return out;
  }, [agent, bufErr, onAir, watched, tsOnly24, lost24, doneOrCut24, jobs, review.length]);

  return (
    <div className="space-y-6">
      <PageHeader title="Обзор" description="Что происходит с эфирами, клипами и публикацией прямо сейчас." />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="В эфире" value={`${onAir.length} / ${watched.length}`} hint="каналов под наблюдением" tone={onAir.length ? "primary" : undefined} />
        <Stat label="Клипов за 24 ч" value={clips24.length} hint={`всего ${clips.length}`} />
        <Stat label="Моменты за 24 ч" value={hl24.length} hint={`клипов ${doneOrCut24}${lost24 ? ` · потеряно ${lost24}` : ""}${tsOnly24 ? ` · таймкоды ${tsOnly24}` : ""}`} tone={lost24 >= 5 && lost24 > doneOrCut24 * 0.25 ? "warning" : undefined} />
        <Stat label="Ролики в работе" value={running.length} hint={review.length ? `${review.length} ждут проверки` : "очередь пуста"} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Panel title="Требует внимания" bodyClassName="p-0">
          {!issues.length ? (
            <div className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-primary" /> Всё работает, вмешательство не нужно.</div>
          ) : issues.map((i, k) => (
            <div key={k} className="flex items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-0">
              <AlertTriangle className={`h-4 w-4 shrink-0 ${i.tone === "destructive" ? "text-destructive" : i.tone === "warning" ? "text-warning" : "text-muted-foreground"}`} />
              <span className="flex-1">{i.text}</span>
              <Button asChild size="sm" variant="ghost" className="shrink-0"><Link to={i.to}>{i.action} <ArrowRight className="h-3.5 w-3.5" /></Link></Button>
            </div>
          ))}
        </Panel>

        <Panel title="Каналы" actions={<Button asChild size="sm" variant="ghost"><Link to="/sources">Все <ArrowRight className="h-3.5 w-3.5" /></Link></Button>} bodyClassName="p-0">
          {!watched.length ? <p className="px-4 py-4 text-sm text-muted-foreground">Нет каналов под наблюдением.</p> :
            [...watched].sort((a, b) => Number(b.observation === "live") - Number(a.observation === "live")).slice(0, 8).map((m) => {
              const n = hl24.filter((h) => h.monitor_id === m.id).length;
              return (
                <div key={m.id} className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm last:border-0">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${m.observation === "live" ? "pulse-dot bg-primary" : "bg-muted-foreground/40"}`} />
                  <span className="min-w-0 flex-1 truncate">{m.channel_title || m.input}</span>
                  <span className="text-[11px] text-muted-foreground">{m.platform}</span>
                  {n > 0 && <Pill tone="info">{n} за 24 ч</Pill>}
                </div>
              );
            })}
        </Panel>
      </div>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Свежие клипы</h2>
          <Button asChild size="sm" variant="ghost"><Link to="/library">Все клипы <ArrowRight className="h-3.5 w-3.5" /></Link></Button>
        </div>
        {!clips.length ? (
          <EmptyState icon={Film} title="Клипов пока нет">Как только рекордер вырежет момент из эфира, он появится здесь.</EmptyState>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{clips.slice(0, 5).map((c) => <ClipCard key={c.job.id} clip={c} />)}</div>
        )}
      </section>

      {!watched.length && (
        <EmptyState icon={Radio} title="Начните с канала" action={<Button asChild size="sm"><Link to="/sources">Добавить канал</Link></Button>}>
          Добавьте YouTube или Twitch канал — приложение будет ловить всплески чата и речи и превращать их в клипы.
        </EmptyState>
      )}
      <p className="text-[11px] text-muted-foreground">Последний клип: {clips[0] ? fmtAgo(clips[0].at) : "—"}</p>
    </div>
  );
}
