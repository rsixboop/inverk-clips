import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, ExternalLink, RefreshCw } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { PageHeader, Panel, Pill, Segmented, fmtAgo } from "@/components/layout/Page";
import { BarList, MiniColumns, Section, SortTable, Tile, nf, pct, usd, type Col } from "@/components/analytics/parts";
import { getAnalytics, refreshReach } from "@/lib/analytics.functions";
import { TRIGGER_LABEL, type Analytics } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/analytics")({
  head: () => ({ meta: [
    { title: "Аналитика — Inverk Clips" }, { name: "description", content: "Воронка конвейера, просмотры TikTok, стримеры, затраты и запись." },
    { property: "og:title", content: "Аналитика — Inverk Clips" }, { property: "og:description", content: "Аналитика конвейера клипов." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <AnalyticsPage />}</AppShell>,
});

type Days = "1" | "7" | "30";
const SECTIONS = [
  ["summary", "Сводка"], ["reach", "Просмотры"], ["funnel", "Воронка"], ["dynamics", "Динамика"], ["tiktok", "TikTok"], ["streamers", "Стримеры"],
  ["content", "Категории"], ["costs", "Затраты"], ["recording", "Запись"],
] as const;
const TASK: Record<string, string> = { scene: "кадр сцены", event: "событие в кадре", dialogue: "оценка речи", describe: "описание клипа", plan: "планирование", news: "новости", translate: "перевод", layout: "раскладка", caption: "подписи и обрезка", category: "игра клипа", safety: "нагота и обложка", moment: "оценка момента", whisper_live: "речь в эфире", whisper_clip: "субтитры клипа", benchmark: "тест" };
const STATE: Record<string, { label: string; tone: "primary" | "warning" | "muted" | "destructive" }> = { buffering: { label: "пишет", tone: "primary" }, backoff: { label: "переподключение", tone: "warning" }, idle: { label: "не в эфире", tone: "muted" } };

function AnalyticsPage() {
  const [days, setDays] = useState<Days>("7");
  const get = useServerFn(getAnalytics);
  const q = useQuery({ queryKey: ["analytics", days], queryFn: () => get({ data: { days: Number(days) as 1 | 7 | 30 } }), staleTime: 60_000, refetchInterval: 5 * 60_000, placeholderData: (p) => p });
  const a = q.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Аналитика" description="Весь конвейер в цифрах: от найденного момента до просмотров в TikTok. Таблицы сортируются кликом по заголовку."
        actions={<>
          <Segmented value={days} onChange={setDays} items={[{ key: "1", label: "24 часа" }, { key: "7", label: "7 дней" }, { key: "30", label: "30 дней" }] as const} />
          <Button size="sm" variant="ghost" onClick={() => q.refetch()} disabled={q.isFetching} title="Обновить"><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /></Button>
        </>} />
      <SectionNav />
      {q.error && <Panel><p className="text-sm text-destructive">{(q.error as Error).message}</p></Panel>}
      {!a ? <Skeleton /> : <div className={cn("space-y-8 transition-opacity", q.isFetching && "opacity-60")}><Body a={a} /></div>}
    </div>
  );
}

function SectionNav() {
  const [active, setActive] = useState<string>("summary");
  useEffect(() => {
    const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((x, y) => x.boundingClientRect.top - y.boundingClientRect.top)[0]; if (v) setActive(v.target.id); }, { rootMargin: "-120px 0px -60% 0px" });
    for (const [id] of SECTIONS) { const el = document.getElementById(id); if (el) io.observe(el); }
    return () => io.disconnect();
  });
  return (
    <nav aria-label="Разделы" className="sticky top-0 z-20 -mx-1 flex gap-1 overflow-x-auto border-b border-border bg-background/90 px-1 py-2 backdrop-blur">
      {SECTIONS.map(([id, label]) => (
        <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }); }}
          className={cn("whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors", active === id ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>{label}</a>
      ))}
    </nav>
  );
}

function Skeleton() {
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <div key={i} className="panel h-24 animate-pulse" />)}</div>;
}

function Body({ a }: { a: Analytics }) {
  const k = a.kpi; const per = a.period.days === 1 ? "за 24 часа" : `за ${a.period.days} дней`;
  const series = a.series.map((b) => ({ ...b }));
  const trig = (t: string | null) => (t ? TRIGGER_LABEL[t] ?? t : "—");
  return (
    <>
      <Section id="summary" title="Сводка" description={`Итоги ${per}; стрелки — сравнение с предыдущим таким же периодом.`}>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Tile label="Моменты" value={nf(k.moments)} sub="найдено в эфирах" />
          <Tile label="Клипы" value={nf(k.clips)} delta={{ now: k.clips, prev: k.prev.clips }} />
          <Tile label="Опубликовано" value={nf(k.posted)} delta={{ now: k.posted, prev: k.prev.posted }} />
          <Tile label="Просмотры" value={nf(k.views)} delta={{ now: k.views, prev: k.prev.views }} />
          <Tile label="Просм. на пост" value={nf(k.avgViews)} sub={k.avgWatch ? `досмотр ${nf(k.avgWatch, 1)} с` : undefined} />
          <Tile label="Расход ИИ" value={usd(k.aiUsd)} sub={k.aiSince && Date.parse(k.aiSince) > Date.parse(a.period.from) + 86_400_000 ? `учёт ведётся с ${k.aiSince.slice(8, 10)}.${k.aiSince.slice(5, 7)}` : k.posted ? `≈ ${usd(k.aiUsd != null ? k.aiUsd / k.posted : null)} на пост` : undefined} />
        </div>
        <p className="text-xs text-muted-foreground">В очереди Buffer: <b className="text-foreground">{nf(k.scheduled)}</b> · упаковано {nf(k.packaged)} · твои оценки клипов: 👍 {k.likes} · 👎 {k.dislikes}</p>
      </Section>

      <Reach a={a} />

      <Section id="funnel" title="Воронка" description="Что стало с моментами, найденными за период: сколько дошло до каждого шага и где они отсеиваются.">
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="Путь момента" description="Процент — доля от предыдущего шага.">
            <BarList rows={a.funnel.map((f) => ({ key: f.key, label: f.label, value: f.value, hint: f.hint }))}
              extra={(key) => { const i = a.funnel.findIndex((f) => f.key === key); return i > 0 ? <span className="ml-1.5 text-muted-foreground">{pct(a.funnel[i]!.value, a.funnel[i - 1]!.value)}</span> : null; }} />
          </Panel>
          <Panel title="Куда уходят моменты" description="Почему момент не стал клипом. Наведи на строку — пояснение.">
            {a.drops.length ? <BarList tone="muted" rows={a.drops.map((d) => ({ key: d.key, value: d.value, hint: d.hint, tone: d.key === "rec_loss" ? "warning" as const : "muted" as const,
              label: d.key === "rec_loss" ? <span className="inline-flex items-center gap-1"><AlertTriangle className="h-3 w-3 text-warning" />{d.label}</span> : d.label }))} />
              : <p className="text-xs text-muted-foreground">Потерь нет.</p>}
          </Panel>
        </div>
      </Section>

      <Section id="dynamics" title="Динамика" description={a.period.hourly ? "По часам за последние сутки (время Осло)." : "По календарным дням (время Осло); число справа — сумма по столбикам."}>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <MiniColumns title="Моменты" data={series} field="moments" total={nf(series.reduce((s, b) => s + b.moments, 0))} />
          <MiniColumns title="Клипы" data={series} field="clips" total={nf(series.reduce((s, b) => s + b.clips, 0))} />
          <MiniColumns title="Публикации" data={series} field="posts" total={nf(series.reduce((s, b) => s + b.posts, 0))} />
          <MiniColumns title="Просмотры (по дню публикации)" data={series} field="views" total={nf(series.reduce((s, b) => s + b.views, 0))} />
          <MiniColumns title="Потери из-за записи" data={series} field="lost" color="var(--warning)" total={nf(series.reduce((s, b) => s + b.lost, 0))} />
          {!a.period.hourly && <MiniColumns title="Расход ИИ, $" data={series} field="ai_usd" fmt={(v) => `$${v.toFixed(2)}`} color="var(--chart-2)" total={usd(series.reduce((s, b) => s + (b.ai_usd ?? 0), 0))} />}
        </div>
      </Section>

      <Section id="tiktok" title="TikTok" description="Опубликованные за период посты и текущая очередь. Метрики приходят из Buffer (обновление раз в 2 часа).">
        <Panel title="Аккаунты" bodyClassName="pt-1">
          <SortTable rows={a.accounts} rowKey={(r) => r.id} initial="views" cols={[
            { key: "name", label: "Аккаунт", align: "left", value: (r) => r.name, render: (r) => <span className="font-medium">@{r.name}</span> },
            { key: "sent", label: "Вышло", value: (r) => r.sent },
            { key: "scheduled", label: "В очереди", value: (r) => r.scheduled },
            { key: "views", label: "Просмотры", value: (r) => r.views },
            { key: "avg", label: "На пост", value: (r) => r.avgViews, render: (r) => nf(r.avgViews) },
            { key: "watch", label: "Досмотр, с", value: (r) => r.avgWatch, render: (r) => nf(r.avgWatch, 1), title: "Среднее время просмотра" },
            { key: "likes", label: "Лайки", value: (r) => r.likes },
            { key: "comments", label: "Комм.", value: (r) => r.comments },
            { key: "shares", label: "Репосты", value: (r) => r.shares },
          ]} />
        </Panel>
        <Panel title="Лучшие посты" description="Топ по просмотрам за период." bodyClassName="pt-1">
          <SortTable rows={a.topPosts} rowKey={(r) => r.id} initial="views" cols={[
            { key: "text", label: "Пост", align: "left", value: (r) => r.text, render: (r) => (
              <span className="flex max-w-[22rem] items-center gap-1.5">
                <span className="truncate" title={r.text}>{r.text}</span>
                {r.link && <a href={r.link} target="_blank" rel="noreferrer" className="shrink-0 text-muted-foreground hover:text-primary" title="Открыть в TikTok"><ExternalLink className="h-3.5 w-3.5" /></a>}
              </span>) },
            { key: "account", label: "Аккаунт", align: "left", value: (r) => r.account, render: (r) => `@${r.account}` },
            { key: "streamer", label: "Стример", align: "left", value: (r) => r.streamer },
            { key: "trigger", label: "Повод", align: "left", value: (r) => trig(r.trigger) },
            { key: "views", label: "Просмотры", value: (r) => r.views },
            { key: "watch", label: "Досмотр, с", value: (r) => r.avgWatch, render: (r) => nf(r.avgWatch, 1) },
            { key: "likes", label: "Лайки", value: (r) => r.likes },
            { key: "sent", label: "Вышел", value: (r) => r.sent_at, render: (r) => fmtAgo(r.sent_at) },
          ]} empty="За период ничего не опубликовано" />
        </Panel>
      </Section>

      <Section id="streamers" title="Стримеры" description="Моменты и клипы — найденные за период; публикации и просмотры — посты, вышедшие за период. Удалённые каналы приглушены.">
        <Panel bodyClassName="pt-1">
          <SortTable rows={a.streamers} rowKey={(r) => r.id} initial="views" dim={(r) => r.archived} cols={[
            { key: "name", label: "Стример", align: "left", value: (r) => r.name, render: (r) => <span className="inline-flex items-center gap-1.5 font-medium">{r.name}{r.mode === "timestamp_only" && <Pill>таймкоды</Pill>}{r.archived && <Pill>удалён</Pill>}</span> },
            { key: "moments", label: "Моменты", value: (r) => r.moments },
            { key: "clips", label: "Клипы", value: (r) => r.clips },
            { key: "conv", label: "Конверсия", value: (r) => (r.moments ? r.clips / r.moments : null), render: (r) => pct(r.clips, r.moments), title: "Доля моментов, ставших клипами" },
            { key: "packaged", label: "Упаковано", value: (r) => r.packaged },
            { key: "posted", label: "Вышло", value: (r) => r.posted },
            { key: "views", label: "Просмотры", value: (r) => r.views },
            { key: "avg", label: "На пост", value: (r) => r.avgViews, render: (r) => nf(r.avgViews) },
            { key: "rating", label: "👍/👎", value: (r) => r.likes - r.dislikes, render: (r) => (r.likes || r.dislikes ? `${r.likes}/${r.dislikes}` : "—") },
            { key: "ai", label: "Отсеял ИИ", value: (r) => r.aiRejected },
            { key: "off", label: "Не та игра", value: (r) => r.offCategory },
            { key: "lost", label: "Потери записи", value: (r) => r.lost, render: (r) => <span className={cn(r.lost > 0 && "text-warning")}>{nf(r.lost)}</span> },
          ]} />
        </Panel>
      </Section>

      <Section id="content" title="Категории и поводы" description="Какие игры и какие поводы для клипа (чат, речь, событие) дают больше просмотров.">
        <div className="grid gap-3 xl:grid-cols-2">
          <Panel title="Категории" bodyClassName="pt-1">
            <SortTable rows={a.categories} rowKey={(r) => r.name} initial="views" cols={[
              { key: "name", label: "Категория", align: "left", value: (r) => r.name },
              { key: "clips", label: "Клипы", value: (r) => r.clips },
              { key: "packaged", label: "Упаковано", value: (r) => r.packaged },
              { key: "posted", label: "Вышло", value: (r) => r.posted },
              { key: "views", label: "Просмотры", value: (r) => r.views },
              { key: "avg", label: "На пост", value: (r) => r.avgViews, render: (r) => nf(r.avgViews) },
              { key: "rating", label: "👍/👎", value: (r) => r.likes - r.dislikes, render: (r) => (r.likes || r.dislikes ? `${r.likes}/${r.dislikes}` : "—") },
            ]} />
          </Panel>
          <Panel title="Поводы" bodyClassName="pt-1">
            <SortTable rows={a.triggers} rowKey={(r) => r.trigger} initial="clips" cols={[
              { key: "trigger", label: "Повод", align: "left", value: (r) => trig(r.trigger) },
              { key: "moments", label: "Моменты", value: (r) => r.moments },
              { key: "clips", label: "Клипы", value: (r) => r.clips },
              { key: "conv", label: "Конверсия", value: (r) => (r.moments ? r.clips / r.moments : null), render: (r) => pct(r.clips, r.moments) },
              { key: "posted", label: "Вышло", value: (r) => r.posted },
              { key: "avg", label: "На пост", value: (r) => r.avgViews, render: (r) => nf(r.avgViews) },
              { key: "rating", label: "👍/👎", value: (r) => r.likes - r.dislikes, render: (r) => (r.likes || r.dislikes ? `${r.likes}/${r.dislikes}` : "—") },
            ]} />
          </Panel>
        </div>
      </Section>

      <Section id="costs" title="Затраты" description="Все платные вызовы ИИ (fal: модели и распознавание речи). Лимит в день задаётся в настройках.">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <Panel title="Сегодня">
            <div className="text-3xl font-semibold">{usd(a.costs.todayUsd)}<span className="ml-1 text-sm font-normal text-muted-foreground">из {usd(a.costs.cap)}</span></div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={a.costs.cap} aria-valuenow={a.costs.todayUsd}>
              <div className={cn("h-full rounded-full", a.costs.todayUsd >= a.costs.cap ? "bg-destructive" : a.costs.todayUsd >= a.costs.cap * 0.8 ? "bg-warning" : "bg-primary")} style={{ width: `${Math.min(100, (a.costs.todayUsd / Math.max(a.costs.cap, 0.01)) * 100)}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{nf(a.costs.todayCalls)} вызовов · день считается по UTC</p>
          </Panel>
          <Panel title="Сегодня по задачам">
            {a.costs.byTask.length ? <BarList rows={a.costs.byTask.map((t) => ({ key: t.task, label: TASK[t.task] ?? t.task, value: t.usd, hint: `${t.calls} вызовов` }))} fmt={(v) => `$${v.toFixed(3)}`} />
              : <p className="text-xs text-muted-foreground">Сегодня трат ещё не было.</p>}
          </Panel>
        </div>
      </Section>

      <Section id="recording" title="Запись" description="Состояние рекордера на VPS по каналам с записью. Потери — моменты за период, на которые не было видео.">
        <Panel bodyClassName="pt-1">
          <SortTable rows={a.recording} rowKey={(r) => r.id} initial="lost" cols={[
            { key: "name", label: "Канал", align: "left", value: (r) => r.name, render: (r) => <span className="font-medium">{r.name}</span> },
            { key: "state", label: "Статус", align: "left", value: (r) => r.state, render: (r) => { const s = STATE[r.state] ?? { label: r.state, tone: "muted" as const }; return <Pill tone={r.error && r.live ? "destructive" : s.tone} pulse={r.state === "buffering"}>{s.label}</Pill>; } },
            { key: "buffer", label: "Буфер", value: (r) => r.buffer_s, render: (r) => (r.buffer_s ? `${Math.round(r.buffer_s / 60)} мин` : "—") },
            { key: "quality", label: "Качество", align: "left", value: (r) => r.quality },
            { key: "clips", label: "Клипы", value: (r) => r.clips },
            { key: "lost", label: "Потери", value: (r) => r.lost, render: (r) => <span className={cn(r.lost > 0 && "text-warning")}>{nf(r.lost)}</span> },
            { key: "version", label: "Версия", value: (r) => r.version },
            { key: "error", label: "Ошибка", align: "left", value: (r) => r.error, render: (r) => <span className="block max-w-[16rem] truncate text-muted-foreground" title={r.error ?? ""}>{r.error ?? "—"}</span> },
          ]} />
        </Panel>
      </Section>
    </>
  );
}

/** All-time views and likes per TikTok account and YouTube channel, with a manual refresh. */
function Reach({ a }: { a: Analytics }) {
  const r = a.reach; const qc = useQueryClient(); const refresh = useServerFn(refreshReach);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await refresh();
      toast.success("Запросил свежие цифры у Buffer и YouTube — обновятся за ~1 минуту");
      for (const ms of [20_000, 45_000, 80_000]) setTimeout(() => qc.invalidateQueries({ queryKey: ["analytics"] }), ms);
      setTimeout(() => setBusy(false), 80_000);
    } catch (e) { toast.error((e as Error).message); setBusy(false); }
  };
  return (
    <Section id="reach" title="Просмотры и лайки" description="За всё время по всем опубликованным роликам. TikTok — по данным Buffer (сам Buffer подтягивает цифры из TikTok с задержкой), YouTube — напрямую из YouTube API.">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button size="sm" variant="secondary" onClick={run} disabled={busy}><RefreshCw className={cn("h-4 w-4", busy && "animate-spin")} />Обновить просмотры</Button>
        <span>TikTok обновлён {fmtAgo(r.synced.buffer)} · YouTube {fmtAgo(r.synced.youtube)}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile label="Всего просмотров" value={nf(r.totals.views)} sub={`${nf(r.totals.posts)} роликов`} />
        <Tile label="Всего лайков" value={nf(r.totals.likes)} sub={`${nf(r.totals.comments)} комментариев`} />
        <Tile label="TikTok просмотры" value={nf(r.totals.tiktokViews)} />
        <Tile label="TikTok лайки" value={nf(r.totals.tiktokLikes)} />
        <Tile label="YouTube просмотры" value={nf(r.totals.youtubeViews)} />
        <Tile label="YouTube лайки" value={nf(r.totals.youtubeLikes)} />
      </div>
      <Panel title="По каналам" bodyClassName="pt-1">
        <SortTable rows={r.channels} rowKey={(c) => `${c.platform}:${c.id}`} initial="views" cols={[
          { key: "name", label: "Канал", align: "left", value: (c) => c.name, render: (c) => (
            <span className="inline-flex items-center gap-1.5 font-medium"><span className={cn("h-2 w-2 rounded-full", c.platform === "tiktok" ? "bg-foreground" : "bg-destructive")} />{c.platform === "tiktok" ? `@${c.name}` : c.name}<span className="text-[10px] font-normal text-muted-foreground">{c.platform === "tiktok" ? "TikTok" : "YouTube"}</span></span>) },
          { key: "posts", label: "Роликов", value: (c) => c.posts },
          { key: "views", label: "Просмотры", value: (c) => c.views },
          { key: "avg", label: "На ролик", value: (c) => c.avgViews, render: (c) => nf(c.avgViews) },
          { key: "likes", label: "Лайки", value: (c) => c.likes },
          { key: "comments", label: "Комм.", value: (c) => c.comments },
          { key: "subs", label: "Подписчики", value: (c) => c.subscribers, render: (c) => nf(c.subscribers) },
          { key: "best", label: "Лучший ролик", value: (c) => c.best?.views ?? null, render: (c) => (c.best ? (
            <a href={c.best.link ?? undefined} target="_blank" rel="noreferrer" className="inline-flex max-w-[16rem] items-center gap-1 text-muted-foreground hover:text-primary" title={c.best.title}>
              {nf(c.best.views)}{c.best.title ? <span className="truncate">· {c.best.title}</span> : null}{c.best.link && <ExternalLink className="h-3 w-3 shrink-0" />}
            </a>) : "—") },
        ]} empty="Опубликованных роликов пока нет" />
      </Panel>
    </Section>
  );
}
