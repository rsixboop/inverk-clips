import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Copy, ExternalLink, Play, Plus, RefreshCw, Trash2, Youtube } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Panel, Pill, Segmented, fmtAgo } from "@/components/layout/Page";
import { getYoutubeState, runYoutubeNow, saveYoutubeSettings, youtubeCommand } from "@/lib/youtube.functions";
import { YT_RULE, type YoutubeSettings } from "@/lib/youtube";
import { cn } from "@/lib/utils";

const STATE: Record<string, { label: string; tone: "primary" | "warning" | "muted" | "destructive" }> = {
  uploaded: { label: "загружен", tone: "primary" }, submitted: { label: "загружается", tone: "warning" }, submitting: { label: "в очереди", tone: "muted" }, ambiguous: { label: "проверь в Studio", tone: "destructive" },
};

/** YouTube Shorts: connect channels by device code, map categories, pace per day. Tokens never leave the VPS. */
export function YoutubePanel() {
  const qc = useQueryClient();
  const get = useServerFn(getYoutubeState); const save = useServerFn(saveYoutubeSettings); const cmd = useServerFn(youtubeCommand); const runNow = useServerFn(runYoutubeNow);
  const q = useQuery({ queryKey: ["youtube"], queryFn: () => get(), refetchInterval: (query) => (query.state.data?.auth?.status === "pending" ? 4000 : 30_000) });
  const [draft, setDraft] = useState<YoutubeSettings | null>(null);
  useEffect(() => { if (q.data && !draft) setDraft(q.data.settings); }, [q.data, draft]);
  const d = q.data;
  if (!d || !draft) return <Panel title="YouTube Shorts"><p className="text-sm text-muted-foreground">Загрузка…</p></Panel>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(d.settings);
  const send = async (op: "youtube.connect" | "youtube.refresh" | "youtube.disconnect", channel_id?: string) => {
    try { await cmd({ data: { op, ...(channel_id ? { channel_id } : {}) } }); toast.success(op === "youtube.connect" ? "Запрашиваю код у Google…" : "Отправлено на VPS"); setTimeout(() => qc.invalidateQueries({ queryKey: ["youtube"] }), 2500); }
    catch (e) { toast.error((e as Error).message); }
  };
  const persist = async (next: YoutubeSettings) => {
    try { await save({ data: next }); toast.success("Сохранено"); await qc.invalidateQueries({ queryKey: ["youtube"] }); setDraft(null); } catch (e) { toast.error((e as Error).message); }
  };
  const rule = (id: string) => draft.channels[id] ?? { ...YT_RULE };
  const setRule = (id: string, patch: Partial<typeof YT_RULE>) => setDraft({ ...draft, channels: { ...draft.channels, [id]: { ...rule(id), ...patch } } });
  const auth = d.auth; const authLive = auth?.status === "pending" && auth.expires_at && Date.parse(auth.expires_at) > Date.now();
  const title = (cid: string) => d.channels.find((c) => c.id === cid)?.title ?? cid.slice(0, 8);

  return (
    <div className="space-y-4">
      <Panel title={<span className="inline-flex items-center gap-2"><Youtube className="h-4 w-4 text-destructive" />YouTube Shorts</span>}
        description="Свой YouTube API: загрузка с VPS, ключи и доступы к каналам хранятся только там."
        actions={<div className="flex items-center gap-2 text-xs"><span className="text-muted-foreground">Автопостинг</span><Switch checked={draft.enabled} onCheckedChange={(v) => persist({ ...draft, enabled: v })} aria-label="Автопостинг YouTube" /></div>}>
        {!d.agent ? <p className="text-sm text-muted-foreground">Сначала подключите VPS.</p> : !d.agent.client ? (
          <div className="space-y-1.5 text-sm">
            <p className="text-warning">На VPS нет ключа Google (агент {d.agent.version || "?"}{/^1\.(1[1-9]|[2-9]\d)/.test(d.agent.version ?? "") ? "" : " — нужен 1.11, обновите агент"}).</p>
            <p className="text-xs text-muted-foreground">Положите JSON клиента «TVs and Limited Input devices» в <span className="font-mono">/etc/inverk-agent/youtube_client.json</span> — агент увидит его за ~30 с.</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => send("youtube.connect")} disabled={!!authLive}><Plus className="h-4 w-4" />Подключить канал</Button>
              <Button size="sm" variant="secondary" onClick={() => send("youtube.refresh")} title="Обновить статистику"><RefreshCw className="h-4 w-4" /></Button>
              <Button size="sm" variant="secondary" disabled={!draft.enabled} onClick={async () => { try { toast.message((await runNow()).note); qc.invalidateQueries({ queryKey: ["youtube"] }); } catch (e) { toast.error((e as Error).message); } }}><Play className="h-4 w-4" />Запустить сейчас</Button>
              <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">Видимость
                <Segmented value={draft.privacy} onChange={(v) => persist({ ...draft, privacy: v })} items={[{ key: "private", label: "Приватно" }, { key: "unlisted", label: "По ссылке" }, { key: "public", label: "Публично" }] as const} />
              </div>
            </div>
            {draft.privacy !== "private" && <p className="text-xs text-warning">Пока Google не одобрил проект (аудит API), YouTube всё равно сделает загрузки приватными.</p>}
            {authLive && auth && (
              <div className="rounded-lg border border-primary/40 bg-primary/10 p-3 text-sm">
                <p>Открой <a className="font-medium text-primary underline" href={auth.verification_url} target="_blank" rel="noreferrer">{auth.verification_url}</a> на телефоне или компьютере и введи код:</p>
                <div className="mt-2 flex items-center gap-2"><span className="font-mono text-2xl font-bold tracking-widest">{auth.user_code}</span>
                  <Button size="sm" variant="ghost" onClick={() => { navigator.clipboard.writeText(auth.user_code ?? ""); toast.success("Код скопирован"); }}><Copy className="h-4 w-4" /></Button></div>
                <p className="mt-1 text-xs text-muted-foreground">Выбери нужный канал. На предупреждении «приложение не проверено» — «Дополнительно → Перейти». Код действует до {new Date(auth.expires_at!).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}.</p>
              </div>
            )}
            {auth?.status === "done" && d.authAt && Date.now() - Date.parse(d.authAt) < 10 * 60_000 && <p className="text-sm text-primary">Подключён канал «{auth.title}». Выбери ему категории ниже и сохрани.</p>}
            {auth?.status === "error" && d.authAt && Date.now() - Date.parse(d.authAt) < 30 * 60_000 && <p className="text-sm text-destructive">Не получилось подключить: {auth.error}</p>}
          </div>
        )}
      </Panel>

      {d.channels.length > 0 && (
        <Panel title="Каналы" description="Каждый канал берёт лучшие упакованные клипы своих категорий и грузит их равномерно в своё окно (время Осло). Один клип уходит на YouTube только один раз; в TikTok он может выйти тоже."
          actions={dirty ? <Button size="sm" onClick={() => persist(draft)}>Сохранить</Button> : undefined}>
          <div className="space-y-3">
            {d.channels.map((c) => {
              const r = rule(c.id); const known = !!draft.channels[c.id];
              return (
                <div key={c.id} className={cn("rounded-lg border border-border p-3", !r.enabled && "opacity-60")}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{c.title ?? c.id}</span>
                    <span className="text-xs text-muted-foreground">{c.subscribers != null ? `${c.subscribers} подп. · ${c.views ?? 0} просм. · ${c.videos ?? 0} видео` : ""}</span>
                    {c.error && <Pill tone="destructive">{c.error}</Pill>}
                    {!known && <Pill tone="warning">не настроен</Pill>}
                    <span className="ml-auto flex items-center gap-2">
                      <Switch checked={r.enabled} onCheckedChange={(v) => setRule(c.id, { enabled: v })} aria-label="Канал включён" />
                      <Button size="sm" variant="ghost" title="Отключить канал" onClick={() => confirm(`Отключить «${c.title}» от Inverk? Доступ будет отозван.`) && send("youtube.disconnect", c.id)}><Trash2 className="h-4 w-4" /></Button>
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {d.categories.map((cat) => { const on = r.categories.includes(cat.id); return (
                      <button key={cat.id} type="button" onClick={() => setRule(c.id, { categories: on ? r.categories.filter((x) => x !== cat.id) : [...r.categories, cat.id] })}
                        className={cn("rounded-full border px-2.5 py-1 text-xs", on ? "border-primary/60 bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>{cat.name}</button>); })}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>в день</span><Input aria-label="Роликов в день" type="number" min={0} max={10} value={r.per_day} onChange={(e) => setRule(c.id, { per_day: Number(e.target.value) })} className="h-7 w-16" />
                    <span>с</span><Input aria-label="С" type="time" value={r.from} onChange={(e) => setRule(c.id, { from: e.target.value })} className="h-7 w-24" />
                    <span>до</span><Input aria-label="До" type="time" value={r.to} onChange={(e) => setRule(c.id, { to: e.target.value })} className="h-7 w-24" />
                  </div>
                </div>
              );
            })}
          </div>
          {draft.last_note && <p className="mt-3 text-xs text-muted-foreground">Последний запуск {fmtAgo(draft.last_run)}: {draft.last_note}</p>}
        </Panel>
      )}

      {d.ledger.length > 0 && (
        <Panel title="Загрузки" bodyClassName="pt-1">
          <ul className="divide-y divide-border/60 text-sm">
            {d.ledger.map((l) => { const s = STATE[l.state] ?? { label: l.state, tone: "muted" as const }; const v = l.video_id ? d.videos[l.video_id] : undefined; return (
              <li key={l.job_id} className="flex flex-wrap items-center gap-2 py-2">
                <Pill tone={s.tone}>{s.label}</Pill>
                <span className="min-w-0 flex-1 truncate" title={l.title}>{l.title ?? l.job_id.slice(0, 8)}</span>
                <span className="text-xs text-muted-foreground">{title(l.channel)} · {fmtAgo(l.at)}{v ? ` · ${v.views ?? 0} просм. · ${v.privacy === "private" ? "приватно" : v.privacy === "unlisted" ? "по ссылке" : "публично"}` : ""}</span>
                {l.url && <a href={l.url} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-primary" title="Открыть на YouTube"><ExternalLink className="h-4 w-4" /></a>}
              </li>); })}
          </ul>
        </Panel>
      )}
    </div>
  );
}
