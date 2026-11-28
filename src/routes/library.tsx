import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { packClip, packStates, categoriesGet } from "@/lib/ai.functions";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Film, Search } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { PageHeader, EmptyState, Segmented } from "@/components/layout/Page";
import { ClipCard } from "@/components/clips/ClipCard";
import { useClips, type ClipSource, type PackInfo } from "@/components/clips/useClips";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/library")({
  head: () => ({ meta: [
    { title: "Клипы — Inverk Clips" }, { name: "description", content: "Все готовые MP4: моменты эфиров, записи из папки и ролики." },
    { property: "og:title", content: "Клипы — Inverk Clips" }, { property: "og:description", content: "Все готовые MP4 в одном месте." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <Clips />}</AppShell>,
});

type Filter = "all" | ClipSource;
type Period = "24h" | "7d" | "all";
const PERIOD_MS: Record<Period, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, all: Infinity };
const PAGE = 24;

function Clips() {
  const { clips, loading } = useClips();
  const qc = useQueryClient(); const states = useServerFn(packStates); const pack = useServerFn(packClip);
  // Polling also advances packaging between cron ticks while this page is open.
  const packs = useQuery({ queryKey: ["packs"], queryFn: () => states(), refetchInterval: (q) => ((q.state.data ?? []) as PackInfo[]).some((p) => !["done", "failed"].includes(p.state)) ? 8000 : 60000 }).data as PackInfo[] | undefined;
  const packBy = useMemo(() => new Map((packs ?? []).map((p) => [p.src_job, p])), [packs]);
  async function onPack(jobId: string) {
    try { await pack({ data: { job_id: jobId } }); toast.success("Упаковка запущена: речь → раскладка → рендер на VPS"); qc.invalidateQueries({ queryKey: ["packs"] }); }
    catch (e) { toast.error((e as Error).message); }
  }
  const [filter, setFilter] = useState<Filter>("all");
  const [period, setPeriod] = useState<Period>("all");
  const [channel, setChannel] = useState("");
  const [cat, setCat] = useState("");
  const getCats = useServerFn(categoriesGet);
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => getCats() }).data ?? [];
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);

  const channels = useMemo(() => [...new Set(clips.map((c) => c.channel).filter(Boolean) as string[])].sort(), [clips]);
  const count = (f: Filter) => (f === "all" ? clips.length : clips.filter((c) => c.source === f).length);
  const list = useMemo(() => {
    const now = Date.now(); const needle = q.trim().toLowerCase();
    return clips.filter((c) => (filter === "all" || c.source === filter)
      && (!channel || c.channel === channel)
      && (!cat || (cat === "none" ? !c.category?.id : c.category?.id === cat))
      && now - Date.parse(c.at) <= PERIOD_MS[period]
      && (!needle || `${c.title} ${c.reason ?? ""} ${c.job.caption ?? ""}`.toLowerCase().includes(needle)));
  }, [clips, filter, channel, period, q, cat]);

  return (
    <div>
      <PageHeader title="Клипы" description="Все готовые MP4 в одном месте: моменты из эфиров, записи из папки и собранные ролики." />
      <div className="mb-4 flex flex-col gap-2 lg:flex-row lg:items-center">
        <Segmented value={filter} onChange={(v) => { setFilter(v); setShown(PAGE); }} items={[
          { key: "all", label: `Все · ${count("all")}` }, { key: "live", label: `Эфиры · ${count("live")}` },
          { key: "pack", label: `Упакованные · ${count("pack")}` }, { key: "folder", label: `Папка · ${count("folder")}` }, { key: "render", label: `Ролики · ${count("render")}` },
        ]} />
        <Segmented value={period} onChange={(v) => { setPeriod(v); setShown(PAGE); }} items={[{ key: "24h", label: "24 ч" }, { key: "7d", label: "7 дней" }, { key: "all", label: "Всё время" }]} />
        <div className="flex flex-1 gap-2">
          {cats.length > 0 && (
            <select aria-label="Категория" value={cat} onChange={(e) => { setCat(e.target.value); setShown(PAGE); }} className="h-9 rounded-md border border-input bg-background px-2 text-xs">
              <option value="">Все категории</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}<option value="none">Без категории</option>
            </select>
          )}
          {channels.length > 1 && (
            <select aria-label="Канал" value={channel} onChange={(e) => { setChannel(e.target.value); setShown(PAGE); }} className="h-9 rounded-md border border-input bg-background px-2 text-xs">
              <option value="">Все каналы</option>{channels.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по описанию и подписи" className="h-9 pl-8 text-xs" />
          </div>
        </div>
      </div>

      {loading ? <p className="text-sm text-muted-foreground">Загрузка…</p> : !list.length ? (
        <EmptyState icon={Film} title={clips.length ? "Ничего не найдено" : "Готовых клипов пока нет"}
          action={!clips.length && <Button asChild size="sm" variant="secondary"><Link to="/sources">Открыть эфиры</Link></Button>}>
          {clips.length ? "Измените фильтры или запрос." : "Клипы появятся здесь, когда рекордер вырежет моменты из эфиров или закончится рендер ролика."}
        </EmptyState>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {list.slice(0, shown).map((c) => <ClipCard key={c.job.id} clip={c} pack={packBy.get(c.job.id)} onPack={onPack} categories={cats} />)}
          </div>
          {list.length > shown && <div className="mt-4 text-center"><Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE)}>Показать ещё · осталось {list.length - shown}</Button></div>}
        </>
      )}
    </div>
  );
}
