import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Clapperboard, Plus, ArrowLeft } from "lucide-react";
import { AppShell, StatusBadge } from "@/components/studio/AppShell";
import { CreateForm, JobDetails, Preview } from "@/components/studio/Studio";
import { PageHeader, EmptyState, Segmented, fmtAgo } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { useJobs, type Job } from "@/hooks/use-jobs";
import { stagesFor, isReady } from "@/lib/job-meta";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/queue")({
  head: () => ({ meta: [
    { title: "Ролики — Inverk Clips" }, { name: "description", content: "Создание роликов, задачи рендера, этапы и статусы." },
    { property: "og:title", content: "Ролики — Inverk Clips" }, { property: "og:description", content: "Создание роликов и задачи рендера." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{(uid) => <Videos userId={uid} />}</AppShell>,
});

type F = "active" | "review" | "ready" | "problems" | "all";
const MATCH: Record<F, (j: Job) => boolean> = {
  active: (j) => ["queued", "running", "paused"].includes(j.status),
  review: (j) => j.status === "review",
  ready: (j) => isReady(j.status),
  problems: (j) => ["failed", "blocked"].includes(j.status),
  all: () => true,
};
const ROUTE_LABEL = (j: Job) => j.route === "live" ? "Клип эфира" : j.route === "story" ? "Сюжет" : j.route === "clip" ? "ИИ-нарезка" : "Сборка";

function Videos({ userId }: { userId: string }) {
  // Live clips are registered as jobs too; they belong to Клипы, so this page shows only rendered videos.
  const jobs = (useJobs(true).data ?? []).filter((j) => j.route !== "live");
  const [creating, setCreating] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [filter, setFilter] = useState<F>("all");
  const list = useMemo(() => jobs.filter(MATCH[filter]), [jobs, filter]);
  const job = jobs.find((j) => j.id === sel) ?? null;
  const n = (f: F) => jobs.filter(MATCH[f]).length;

  return (
    <div>
      <PageHeader title="Ролики" description="Собранные ИИ ролики: из запроса, по ссылке или сюжетом. Клипы из эфиров — в разделе «Клипы»."
        actions={<Button onClick={() => setCreating(true)} className="glow"><Plus className="h-4 w-4" /> Новый ролик</Button>} />

      {!jobs.length ? (
        <EmptyState icon={Clapperboard} title="Роликов пока нет" action={<Button size="sm" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Создать первый</Button>}>
          Опишите ролик, выберите футаж или режим сюжета — дальше всё сделает конвейер.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <div className={cn("space-y-3", job && "hidden lg:block")}>
            <Segmented value={filter} onChange={setFilter} items={[
              { key: "all", label: `Все · ${jobs.length}` }, { key: "active", label: `В работе · ${n("active")}` },
              { key: "review", label: `Проверка · ${n("review")}` }, { key: "ready", label: `Готово · ${n("ready")}` }, { key: "problems", label: `Ошибки · ${n("problems")}` },
            ]} />
            <div className="panel overflow-hidden">
              {!list.length && <p className="p-4 text-sm text-muted-foreground">В этой категории пусто.</p>}
              {list.map((j) => (
                <button key={j.id} onClick={() => setSel(j.id)}
                  className={cn("grid w-full grid-cols-[1fr_auto] items-center gap-3 border-b border-border px-4 py-3 text-left last:border-0 hover:bg-accent", sel === j.id && "bg-accent")}>
                  <div className="min-w-0">
                    <div className="truncate text-sm">{(j.plan as unknown as { title?: string } | null)?.title ?? j.prompt}</div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {ROUTE_LABEL(j)} · {isReady(j.status) ? "готово" : stagesFor(j.route).find((s) => s.key === j.stage)?.label ?? j.stage} · {j.target_seconds} с · {fmtAgo(j.created_at)}
                    </div>
                  </div>
                  <StatusBadge status={j.status} />
                </button>
              ))}
            </div>
          </div>

          <div className={cn(!job && "hidden lg:block")}>
            {job ? (
              <div className="space-y-3">
                <Button variant="ghost" size="sm" className="lg:hidden" onClick={() => setSel(null)}><ArrowLeft className="h-4 w-4" /> К списку</Button>
                <div className="panel grid gap-4 p-4 sm:grid-cols-[180px_1fr]">
                  <div className="mx-auto w-full max-w-[220px] sm:max-w-none"><Preview job={job} /></div>
                  <div className="min-w-0"><JobDetails job={job} /></div>
                </div>
              </div>
            ) : (
              <div className="panel flex h-full min-h-60 items-center justify-center p-6 text-sm text-muted-foreground">Выберите ролик слева, чтобы увидеть этапы, сценарий и журнал.</div>
            )}
          </div>
        </div>
      )}

      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 sm:max-w-lg">
          <SheetHeader className="mb-4">
            <SheetTitle>Новый ролик</SheetTitle>
            <SheetDescription>Вертикальный MP4 1080×1920 из запроса, ссылки или ИИ-сюжета.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1"><CreateForm userId={userId} onCreated={(id) => { setSel(id); setCreating(false); setFilter("all"); }} /></div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
