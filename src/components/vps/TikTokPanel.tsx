import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { RefreshCw, Plus, ExternalLink, Copy, Users, Send, AlertTriangle, CheckCircle2 } from "lucide-react";
import { tiktokPost, tiktokRefresh } from "@/lib/vps.functions";
import { agentSupportsBuffer } from "@/lib/vps-ops";
import { useClips } from "@/components/clips/useClips";
import { AutopostPanel } from "./AutopostPanel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Panel, Pill, Segmented, EmptyState, fmtAgo, fmtDateTime } from "@/components/layout/Page";
import { cn } from "@/lib/utils";

type Row = { kind: string; row_key: string; data: any; updated_at: string };
type Mode = "draft" | "queue" | "schedule" | "publish";
/** Buffer connects social accounts only in its own UI (the API publishes to already connected channels). */
const BUFFER_CHANNELS_URL = "https://account.buffer.com/channels";
const LATEST_AGENT = "1.12";
const UPDATE_CMD = "curl -fsSL https://inverk-clips.lovable.app/vps/update.sh | sudo bash";

function agentLatest(v?: string | null) {
  const m = /^(\d+)\.(\d+)/.exec(v ?? ""); if (!m) return false;
  return Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 6);
}

export function TikTokPanel({ agentId, version, rows }: { agentId: string; version: string | null; rows: Row[] }) {
  const refresh = useServerFn(tiktokRefresh); const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [awaitingConnect, setAwaitingConnect] = useState(false);
  const channels = rows.filter((r) => r.kind === "buffer:channels" && r.data.service === "tiktok");
  const posts = rows.filter((r) => r.kind === "buffer:posts" && channels.some((c) => c.row_key === r.data.channel));
  const error = rows.find((r) => r.kind === "buffer:error");
  const agentOk = agentSupportsBuffer(version);
  const retryAt: string | null = error?.data?.retry_at ?? null;
  const limited = !!retryAt && Date.parse(retryAt) > Date.now();
  const rateLimited = limited || /429/.test(error?.data?.error ?? "");
  const rate = channels[0]?.data?.rate as { limit?: string | null; remaining?: string | null } | undefined;
  const lastSync = channels[0]?.updated_at ?? null;

  async function doRefresh(quiet = false) {
    setBusy(true);
    try { await refresh({ data: { agent_id: agentId } }); if (!quiet) toast.success("Обновление в очереди. Не чаще раза в 10 минут — повторные нажатия не тратят лимит Buffer."); await qc.invalidateQueries({ queryKey: ["vps-cmds"] }); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  // After the owner comes back from Buffer's connect page, pick the new account up once.
  useEffect(() => {
    if (!awaitingConnect) return;
    const onFocus = () => { setAwaitingConnect(false); if (!limited) void doRefresh(true); };
    window.addEventListener("focus", onFocus); return () => window.removeEventListener("focus", onFocus);
  }, [awaitingConnect, limited]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-4 pt-2">
      {/* Health strip */}
      <div className="grid gap-3 md:grid-cols-3">
        <HealthCard ok={agentLatest(version)} title={`Агент VPS ${version ?? "?"}`}
          text={agentLatest(version) ? "Актуальная версия: бережёт лимит Buffer и рендерит упаковку клипов." : `Нужна версия ${LATEST_AGENT}: рендер упаковки клипов и защита лимита Buffer.`} />
        <HealthCard ok={!rateLimited} warn={rateLimited} title={rateLimited ? "Лимит Buffer исчерпан" : "Buffer API доступен"}
          text={rateLimited ? (limited ? `Запросы снова будут после ${fmtDateTime(retryAt)}.` : "Buffer отвечает 429. После обновления агента он сам дождётся сброса лимита.") : rate?.remaining != null ? `Осталось запросов: ${rate.remaining}${rate.limit ? ` из ${rate.limit}` : ""}.` : "Ошибок нет."} />
        <HealthCard ok={!!lastSync && Date.now() - Date.parse(lastSync) < 6 * 3600_000} title="Данные аккаунтов"
          text={lastSync ? `Обновлены ${fmtAgo(lastSync)}.${agentLatest(version) ? " Автообновление раз в 2 ч." : ""}` : "Ещё не получены с VPS."} />
      </div>

      {!agentLatest(version) && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 text-warning" /> Обновите агент на VPS — одна команда по SSH</div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-background/60 px-2 py-1.5 font-mono text-xs">{UPDATE_CMD}</code>
            <Button size="sm" variant="secondary" onClick={() => { navigator.clipboard.writeText(UPDATE_CMD); toast.success("Команда скопирована"); }}><Copy className="h-3.5 w-3.5" /> Копировать</Button>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">Службы рекордера и студии не перезапускаются. Через ~30 с здесь появится «Агент VPS {LATEST_AGENT}».</p>
        </div>
      )}

      {/* Accounts */}
      <Panel title="Аккаунты TikTok" description="Подключены в Buffer; публикация идёт через них."
        actions={<Button size="sm" variant="secondary" disabled={busy || limited} onClick={() => doRefresh()}><RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> Обновить</Button>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {channels.map((c) => {
            const mine = posts.filter((p) => p.data.channel === c.row_key);
            const n = (s: string) => mine.filter((p) => p.data.status === s).length;
            const followers = typeof c.data.followers === "number" ? c.data.followers as number : null;
            const state = c.data.disconnected === true ? { t: "отключён", tone: "destructive" as const } : c.data.locked ? { t: "заблокирован", tone: "warning" as const } : c.data.disconnected === false ? { t: "подключён", tone: "primary" as const } : { t: "статус неизвестен", tone: "muted" as const };
            return (
              <div key={c.row_key} className="rounded-lg border border-border p-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 font-display text-sm font-bold uppercase text-primary">{String(c.data.name ?? "?").slice(0, 1)}</div>
                  <div className="min-w-0 flex-1">
                    <a href={`https://www.tiktok.com/@${c.data.name}`} target="_blank" rel="noreferrer" className="block truncate text-sm font-semibold hover:underline">@{c.data.name}</a>
                    <div className="mt-0.5 flex flex-wrap gap-1"><Pill tone={state.tone}>{state.t}</Pill>{c.data.paused && <Pill tone="warning">очередь на паузе</Pill>}</div>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-1 text-center">
                  <Metric label="подписчики" value={followers != null ? followers.toLocaleString("ru-RU") : "—"} title={followers == null ? (c.data.followers_note ?? "Агент старой версии не запрашивает подписчиков") : undefined} />
                  <Metric label="опублик." value={n("sent")} /><Metric label="черновики" value={n("draft")} /><Metric label="в очереди" value={n("scheduled")} />
                </div>
                {followers == null && <p className="mt-2 text-[11px] text-muted-foreground"><Users className="mr-1 inline h-3 w-3" />{c.data.followers_note ?? (agentLatest(version) ? "Ждём первого обновления от агента." : `Подписчики появятся после обновления агента до ${LATEST_AGENT}, если Buffer их отдаёт.`)}</p>}
                {c.data.metrics_note && <p className="mt-1 text-[11px] text-warning">Метрики недоступны: {c.data.metrics_note}</p>}
              </div>
            );
          })}
          {/* Add account */}
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-dashed border-border p-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold"><Plus className="h-4 w-4 text-primary" /> Добавить аккаунт</div>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-[11px] text-muted-foreground">
                <li>Войдите в нужный TikTok в соседней вкладке.</li>
                <li>Нажмите кнопку ниже → «Connect» → TikTok.</li>
                <li>Вернитесь сюда — аккаунт подтянется сам.</li>
              </ol>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" asChild onClick={() => setAwaitingConnect(true)}>
                <a href={BUFFER_CHANNELS_URL} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Подключить в Buffer</a>
              </Button>
              {awaitingConnect && <Button size="sm" variant="ghost" disabled={busy || limited} onClick={() => { setAwaitingConnect(false); void doRefresh(); }}>Я подключил</Button>}
            </div>
            {limited && <p className="text-[11px] text-warning">Новый аккаунт появится после сброса лимита Buffer.</p>}
          </div>
        </div>
        {!channels.length && <p className="mt-3 text-xs text-muted-foreground">Подключённые TikTok-аккаунты ещё не получены с VPS.</p>}
      </Panel>

      <AutopostPanel channels={channels.filter((c) => c.data.disconnected !== true)} />

      <PublishForm agentId={agentId} agentOk={agentOk} limited={limited} channels={channels} onDone={() => qc.invalidateQueries({ queryKey: ["vps-cmds"] })} />

      <PostsPanel posts={posts} channels={channels} />
    </div>
  );
}

function HealthCard({ ok, warn, title, text }: { ok: boolean; warn?: boolean | undefined; title: string; text: string }) {
  return (
    <div className={cn("rounded-lg border p-3", ok ? "border-border" : warn ? "border-destructive/40 bg-destructive/5" : "border-warning/40 bg-warning/5")}>
      <div className="flex items-center gap-2 text-sm font-medium">
        {ok ? <CheckCircle2 className="h-4 w-4 text-primary" /> : <AlertTriangle className={cn("h-4 w-4", warn ? "text-destructive" : "text-warning")} />}{title}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{text}</p>
    </div>
  );
}

function Metric({ label, value, title }: { label: string; value: string | number; title?: string | undefined }) {
  return <div className="rounded-md bg-muted/60 px-1 py-1.5" title={title}><div className="font-display text-sm font-bold">{value}</div><div className="text-[10px] text-muted-foreground">{label}</div></div>;
}

function PublishForm({ agentId, agentOk, limited, channels, onDone }: {
  agentId: string; agentOk: boolean; limited: boolean; channels: Row[]; onDone: () => void;
}) {
  const submit = useServerFn(tiktokPost);
  const { clips } = useClips();
  const [channel, setChannel] = useState(""); const [job, setJob] = useState("");
  const [text, setText] = useState(""); const [mode, setMode] = useState<Mode>("draft"); const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!channel && channels.length === 1) setChannel(channels[0]!.row_key); }, [channels, channel]);
  const selected = channels.find((c) => c.row_key === channel);
  const options = useMemo(() => clips.filter((c) => c.job.output_mime === "video/mp4").slice(0, 80), [clips]);
  const blocked = !agentOk ? "Нужен агент VPS 1.2 или новее." : limited ? "Лимит Buffer исчерпан — отправка временно недоступна." : !channels.length ? "Нет подключённых аккаунтов." : null;

  return (
    <Panel title="Отправить клип в TikTok" description="Черновик появится в Buffer; «Сейчас» и «По расписанию» публикуют без захода в Buffer.">
      <form className="grid gap-3 md:grid-cols-2" onSubmit={async (e) => {
        e.preventDefault(); if (!selected || !job || !text.trim()) return;
        const action = mode === "draft" ? "Создать черновик" : mode === "queue" ? "Поставить в очередь Buffer" : mode === "schedule" ? "Запланировать публикацию" : "Опубликовать сейчас";
        if (!confirm(`${action} в TikTok @${selected.data.name}?`)) return;
        setBusy(true);
        try {
          const r = await submit({ data: { agent_id: agentId, job_id: job, channel_id: channel, authorized_channel_id: channel, text: text.trim(), mode, ...(mode === "schedule" ? { due_at: new Date(due).toISOString() } : {}) } });
          toast.success(`Отправлено на VPS${"existing" in r && r.existing ? " (уже было)" : ""}`); setJob(""); setText(""); onDone();
        } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); }
      }}>
        <div className="space-y-3">
          <label className="block space-y-1"><span className="label-xs">Аккаунт</span>
            <select aria-label="TikTok аккаунт" className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="">Выберите аккаунт</option>{channels.map((c) => <option key={c.row_key} value={c.row_key}>@{c.data.name}</option>)}
            </select></label>
          <label className="block space-y-1"><span className="label-xs">Клип</span>
            <select aria-label="Готовый клип" className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={job} onChange={(e) => { setJob(e.target.value); setText(options.find((c) => c.job.id === e.target.value)?.job.caption ?? ""); }}>
              <option value="">Готовый MP4 из «Клипов»</option>
              {options.map((c) => <option key={c.job.id} value={c.job.id}>{c.title}{c.source === "live" ? " · эфир" : c.source === "folder" ? " · папка" : " · ролик"}</option>)}
            </select></label>
          <div className="space-y-1"><span className="label-xs">Когда</span>
            <Segmented value={mode} onChange={setMode} items={[{ key: "draft", label: "Черновик" }, { key: "queue", label: "В очередь Buffer" }, { key: "publish", label: "Сейчас" }, { key: "schedule", label: "Своё время" }]} />
            {mode === "schedule" && <Input aria-label="Время публикации" type="datetime-local" required value={due} onChange={(e) => setDue(e.target.value)} className="mt-2" />}
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <label className="flex flex-1 flex-col space-y-1"><span className="label-xs">Подпись · {text.length}/2200</span>
            <Textarea aria-label="Подпись TikTok" placeholder="Текст и хэштеги" maxLength={2200} className="min-h-28 flex-1" value={text} onChange={(e) => setText(e.target.value)} /></label>
          {blocked && <p className="text-xs text-warning">{blocked}</p>}
          <Button type="submit" disabled={busy || !!blocked || !selected || !job || !text.trim() || (mode === "schedule" && !due)}>
            <Send className="h-4 w-4" /> {mode === "draft" ? "Создать черновик" : mode === "queue" ? "В очередь Buffer" : mode === "schedule" ? "Запланировать" : "Опубликовать сейчас"}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function PostsPanel({ posts, channels }: { posts: Row[]; channels: Row[] }) {
  const [status, setStatus] = useState<"sent" | "draft" | "scheduled">("sent");
  const n = (s: string) => posts.filter((p) => p.data.status === s).length;
  const list = posts.filter((p) => p.data.status === status);
  return (
    <Panel title="Посты в Buffer" actions={<Segmented value={status} onChange={setStatus} items={[{ key: "sent", label: `Опубликованные · ${n("sent")}` }, { key: "draft", label: `Черновики · ${n("draft")}` }, { key: "scheduled", label: `Очередь · ${n("scheduled")}` }]} />} bodyClassName="p-0">
      {!list.length ? <div className="p-4"><EmptyState title="Пусто">Посты появятся после обновления данных с VPS.</EmptyState></div> : list.map((p) => (
        <div key={p.row_key} className="flex gap-3 border-b border-border px-4 py-3 text-xs last:border-0">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="line-clamp-2 break-words text-sm">{p.data.text || <span className="text-muted-foreground">без подписи</span>}</p>
            <p className="text-muted-foreground">@{channels.find((c) => c.row_key === p.data.channel)?.data.name} · {status === "sent" ? `опубликован ${fmtDateTime(p.data.sent_at)}` : status === "scheduled" ? `запланирован на ${fmtDateTime(p.data.due_at)}` : "черновик"}</p>
            {Array.isArray(p.data.metrics) && p.data.metrics.length > 0 && <div className="flex flex-wrap gap-x-3 gap-y-0.5">{p.data.metrics.filter((m: any) => m.value != null).map((m: any) => <span key={m.type}><b>{Number(m.value).toLocaleString("ru-RU")}{m.unit === "percentage" ? "%" : ""}</b> <span className="text-muted-foreground">{m.name || m.type}</span></span>)}</div>}
            {p.data.error && <p className="text-destructive">{p.data.error}</p>}
          </div>
          {typeof p.data.external_link === "string" && p.data.external_link.startsWith("https://") && <Button asChild size="sm" variant="ghost" className="shrink-0"><a href={p.data.external_link} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /></a></Button>}
        </div>
      ))}
    </Panel>
  );
}
