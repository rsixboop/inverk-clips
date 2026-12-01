import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight, ExternalLink, Eye } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { PageHeader, Panel, Segmented } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";
import { getCalendar } from "@/lib/calendar.functions";
import type { CalItem } from "@/lib/calendar";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/calendar")({
  head: () => ({ meta: [
    { title: "Календарь — Inverk Clips" }, { name: "description", content: "Когда и что выходит в TikTok и на YouTube." },
    { property: "og:title", content: "Календарь — Inverk Clips" }, { property: "og:description", content: "План публикаций по всем аккаунтам." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <CalendarPage />}</AppShell>,
});

const STATUS: Record<CalItem["status"], { label: string; cls: string }> = {
  scheduled: { label: "в очереди", cls: "border-primary/40 text-primary" },
  sent: { label: "вышел", cls: "border-success/40 text-success" },
  public: { label: "открыт", cls: "border-success/40 text-success" },
  uploaded: { label: "загружен", cls: "border-border text-muted-foreground" },
  private: { label: "приватно — открой в Studio", cls: "border-warning/50 text-warning" },
  planned: { label: "по плану", cls: "border-dashed border-border text-muted-foreground" },
  gone: { label: "удалён в TikTok", cls: "border-destructive/50 text-destructive" },
  error: { label: "ошибка Buffer", cls: "border-destructive/50 text-destructive" },
};
const DAY = 86_400_000;
const startOfWeek = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function CalendarPage() {
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [platform, setPlatform] = useState<"all" | "tiktok" | "youtube">("all");
  const [hidden, setHidden] = useState<string[]>([]);
  const get = useServerFn(getCalendar);
  const to = new Date(week.getTime() + 7 * DAY);
  const q = useQuery({ queryKey: ["calendar", week.toISOString()], queryFn: () => get({ data: { from: week.toISOString(), to: to.toISOString() } }), refetchInterval: 120_000, placeholderData: (p) => p });
  const items = useMemo(() => (q.data?.items ?? []).filter((i) => (platform === "all" || i.platform === platform) && !hidden.includes(`${i.platform}:${i.account}`)), [q.data, platform, hidden]);
  const days = Array.from({ length: 7 }, (_, i) => new Date(week.getTime() + i * DAY));
  const byDay = new Map<string, CalItem[]>();
  for (const it of items) { const k = dayKey(new Date(it.at)); byDay.set(k, [...(byDay.get(k) ?? []), it]); }
  const today = dayKey(new Date());
  const counts = { tiktok: items.filter((i) => i.platform === "tiktok").length, youtube: items.filter((i) => i.platform === "youtube").length };
  const range = `${days[0]!.toLocaleDateString("ru-RU", { day: "numeric", month: "long" })} — ${days[6]!.toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}`;

  return (
    <div className="space-y-5">
      <PageHeader title="Календарь" description="Что и когда выходит: очередь Buffer и вышедшие посты TikTok, загрузки YouTube и запланированные по правилам. Время — твоё местное."
        actions={<Segmented value={platform} onChange={setPlatform} items={[{ key: "all", label: "Все" }, { key: "tiktok", label: "TikTok" }, { key: "youtube", label: "YouTube" }] as const} />} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => setWeek(new Date(week.getTime() - 7 * DAY))} aria-label="Прошлая неделя"><ChevronLeft className="h-4 w-4" /></Button>
        <Button size="sm" variant="secondary" onClick={() => setWeek(startOfWeek(new Date()))}>Сегодня</Button>
        <Button size="sm" variant="secondary" onClick={() => setWeek(new Date(week.getTime() + 7 * DAY))} aria-label="Следующая неделя"><ChevronRight className="h-4 w-4" /></Button>
        <span className="ml-1 text-sm font-medium">{range}</span>
        <span className="text-xs text-muted-foreground">· TikTok {counts.tiktok} · YouTube {counts.youtube}</span>
      </div>
      {!!q.data?.accounts.length && (
        <div className="flex flex-wrap gap-1.5">
          {q.data.accounts.filter((a) => platform === "all" || a.platform === platform).map((a) => { const k = `${a.platform}:${a.name}`; const off = hidden.includes(k); return (
            <button key={k} type="button" onClick={() => setHidden(off ? hidden.filter((x) => x !== k) : [...hidden, k])}
              className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", off ? "border-border text-muted-foreground line-through opacity-60" : "border-border bg-muted/40 text-foreground")}>
              <PlatformDot p={a.platform} />{a.platform === "tiktok" ? `@${a.name}` : a.name}
            </button>); })}
        </div>
      )}
      {q.error && <Panel><p className="text-sm text-destructive">{(q.error as Error).message}</p></Panel>}
      <div className={cn("grid gap-2 md:grid-cols-7", q.isFetching && "opacity-70")}>
        {days.map((d) => { const k = dayKey(d); const list = byDay.get(k) ?? []; const isToday = k === today; const past = d.getTime() + DAY < Date.now(); return (
          <section key={k} className={cn("panel flex min-h-40 flex-col gap-1.5 p-2", isToday && "ring-1 ring-primary/60", past && "opacity-80")}>
            <header className="flex items-baseline justify-between px-1">
              <span className={cn("text-xs font-semibold capitalize", isToday && "text-primary")}>{d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric" })}</span>
              <span className="text-[10px] text-muted-foreground">{list.length || ""}</span>
            </header>
            {list.length ? list.map((it) => <Card key={it.id} it={it} />) : <p className="px-1 py-3 text-center text-[11px] text-muted-foreground">пусто</p>}
          </section>); })}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {(Object.keys(STATUS) as CalItem["status"][]).map((s) => <span key={s} className="inline-flex items-center gap-1"><span className={cn("h-2 w-2 rounded-full border", STATUS[s].cls)} />{STATUS[s].label}</span>)}
      </div>
    </div>
  );
}

function PlatformDot({ p }: { p: "tiktok" | "youtube" }) {
  return <span aria-label={p} className={cn("inline-block h-2 w-2 shrink-0 rounded-full", p === "tiktok" ? "bg-foreground" : "bg-destructive")} />;
}

function Card({ it }: { it: CalItem }) {
  const s = STATUS[it.status];
  const body = (
    <div className={cn("rounded-md border bg-background/40 p-2 text-[11px] leading-snug", it.status === "planned" ? "border-dashed border-border" : "border-border", it.link && "hover:border-primary/50")}>
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <PlatformDot p={it.platform} />
        <span className="font-mono text-foreground">{new Date(it.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span>
        <span className="truncate">{it.platform === "tiktok" ? `@${it.account}` : it.account}</span>
        {it.link && <ExternalLink className="ml-auto h-3 w-3 shrink-0" />}
      </div>
      <p className={cn("mt-1 line-clamp-2", it.status === "planned" ? "italic text-muted-foreground" : "text-foreground")} title={it.title}>{it.title}</p>
      <div className="mt-1 flex items-center gap-1.5">
        <span className={cn("rounded border px-1 py-px text-[10px]", s.cls)} title={it.note}>{s.label}</span>
        {it.views != null && <span className="ml-auto inline-flex items-center gap-0.5 text-muted-foreground"><Eye className="h-3 w-3" />{it.views.toLocaleString("ru-RU")}</span>}
      </div>
    </div>
  );
  return it.link ? <a href={it.link} target="_blank" rel="noreferrer" className="block">{body}</a> : body;
}
