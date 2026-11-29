import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ChevronDown, Download, Plus, Play, Square, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { TabCapture } from "@/components/studio/TabCapture";
import { recorderHealth } from "@/lib/recorder-policy";
import { buildWindowsLauncher } from "@/lib/recorder-launcher";
import { addMonitor, setMediaMode, revokeWorkerTokens, createPhilClipToken, createWorkerToken, highlightUrl, liveStatus, monitorAction, tickLive } from "@/lib/live.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, Pill, EmptyState, fmtAgo, type Tone } from "@/components/layout/Page";
import { cn } from "@/lib/utils";

const HS: Record<string, { label: string; tone: Tone }> = {
  timestamp_only: { label: "только таймкод", tone: "muted" }, awaiting_media: { label: "ждёт запись", tone: "info" }, claimed: { label: "режется", tone: "info" },
  done: { label: "MP4 готов", tone: "primary" }, failed: { label: "ошибка", tone: "destructive" }, unavailable: { label: "без видео", tone: "muted" },
};
const MODES = [["timestamp_only", "Только таймкоды"], ["recorder", "Рекордер (свой эфир)"], ["recording_url", "Своя запись по ссылке"]] as const;
const MODE_SHORT: Record<string, string> = { timestamp_only: "таймкоды", recorder: "рекордер", recording_url: "запись по ссылке" };
// Worker timers are not throttled when this tab is in the background, so chat polling keeps going.
function workerSleep(ms: number) { return new Promise<void>((r) => { const w = new Worker(URL.createObjectURL(new Blob([`setTimeout(()=>postMessage(0),${ms})`], { type: "text/javascript" }))); w.onmessage = () => { w.terminate(); r(); }; }); }
const t = (s: string) => new Date(s).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Channel list for the Эфиры page. While it is open and a monitor is active, this tab drives chat polling (the minute cron does it on the published app). */
export function LivePanel({ adding, setAdding }: { adding: boolean; setAdding: (v: boolean) => void }) {
  const qc = useQueryClient();
  const switchMode = useServerFn(setMediaMode); const [swRights, setSwRights] = useState<Record<string, boolean>>({});
  const add = useServerFn(addMonitor), act = useServerFn(monitorAction), tick = useServerFn(tickLive), dl = useServerFn(highlightUrl), status = useServerFn(liveStatus);
  const [input, setInput] = useState(""); const [mode, setMode] = useState<string>("timestamp_only"); const [rec, setRec] = useState(""); const [rights, setRights] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const creds = useQuery({ queryKey: ["live-creds"], queryFn: () => status() }).data;
  const monitors = useQuery({ queryKey: ["live-monitors"], queryFn: async () => (await supabase.from("live_monitors").select("*").order("created_at", { ascending: false })).data ?? [], refetchInterval: 5000, refetchIntervalInBackground: true }).data ?? [];
  const hl = useQuery({ queryKey: ["live-highlights"], queryFn: async () => (await supabase.from("live_highlights").select("*").order("start_at", { ascending: false }).limit(300)).data ?? [], refetchInterval: 5000, refetchIntervalInBackground: true }).data ?? [];
  const scenes = useQuery({ queryKey: ["live-scenes"], queryFn: async () => (await supabase.from("live_scene_checks").select("*").order("frame_at", { ascending: false }).limit(60)).data ?? [], refetchInterval: 10000 }).data ?? [];
  const active = monitors.some((m) => m.status !== "stopped");
  useEffect(() => { if (!active) return; let on = true; const loop = async () => { while (on) { try { await tick(); } catch { /* shown via status */ } await workerSleep(2000); } }; loop(); return () => { on = false; }; }, [active, tick]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["live-monitors"] }); qc.invalidateQueries({ queryKey: ["live-highlights"] }); };
  async function submit() {
    try { await add({ data: { input, media_mode: mode as never, recording_url: rec || undefined, rights } }); setInput(""); setRec(""); setRights(false); setAdding(false); refresh(); toast.success("Канал добавлен"); } catch (e) { toast.error((e as Error).message); }
  }
  async function download(id: string) { try { window.location.href = (await dl({ data: { id } })).url; } catch (e) { toast.error((e as Error).message); } }

  const current = monitors.filter((m) => !m.archived_at).sort((a, b) => Number(b.observation === "live") - Number(a.observation === "live") || Number(a.status === "stopped") - Number(b.status === "stopped"));
  const archived = monitors.filter((m) => m.archived_at);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5 text-[11px]">
        <Pill tone={creds?.youtube ? "primary" : "warning"}>YouTube: {creds?.youtube ? "ключ подключён" : "нет YOUTUBE_API_KEY"}</Pill>
        <Pill tone={creds?.twitchHelix ? "primary" : "warning"}>Twitch: чат анонимно · статус {creds?.twitchHelix ? "через API" : "не проверяется"}</Pill>
      </div>

      {adding && (
        <Panel title="Новый канал" description="Чат читается на сервере; всплески зрителей и эмодзи сохраняются с таймкодом. Видео режется только из своего эфира или своей записи.">
          <div className="grid gap-2 md:grid-cols-[1fr_220px]">
            <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="@handle, youtube.com/live/…, twitch.tv/канал" />
            <select value={mode} onChange={(e) => setMode(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-sm">{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {mode === "recording_url" && <Input value={rec} onChange={(e) => setRec(e.target.value)} placeholder="https://… прямая ссылка на вашу запись или HLS" className="md:col-span-2" />}
            {mode !== "timestamp_only" && <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />Это мой канал или у меня есть разрешение на запись и нарезку</label>}
          </div>
          <div className="mt-3 flex gap-2"><Button size="sm" onClick={submit} disabled={!input}>Следить за каналом</Button><Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Отмена</Button></div>
        </Panel>
      )}

      {!current.length && !adding && (
        <EmptyState title="Каналов пока нет" action={<Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Добавить канал</Button>}>
          Добавьте YouTube или Twitch канал — приложение будет ловить всплески чата и речи.
        </EmptyState>
      )}

      {current.map((m) => {
        const mine = hl.filter((h) => h.monitor_id === m.id);
        const ready = mine.filter((h) => h.status === "done").length;
        const isOpen = !!open[m.id];
        const live = m.observation === "live" && m.status !== "stopped";
        const rs = m.recorder_state as unknown as RecorderState | null;
        const recOk = recorderHealth(rs).heartbeat === "fresh";
        const sc = scenes.filter((x) => x.monitor_id === m.id);
        return (
          <article key={m.id} className="panel overflow-hidden">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", live ? "pulse-dot bg-primary" : m.status === "stopped" ? "bg-muted" : "bg-muted-foreground/40")} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <b className="truncate text-sm">{m.channel_title || m.input}</b>
                  <Pill>{m.platform}</Pill>
                  {m.status === "stopped" ? <Pill>остановлен</Pill> : live ? <Pill tone="primary">в эфире</Pill> : m.observation === "offline" ? <Pill>не в эфире</Pill> : <Pill tone="warning">статус неизвестен</Pill>}
                  <Pill tone={m.media_mode === "timestamp_only" ? "muted" : "info"}>{MODE_SHORT[m.media_mode] ?? m.media_mode}</Pill>
                  {m.media_mode === "recorder" && <Pill tone={recOk ? "primary" : "warning"}>рекордер {recOk ? "на связи" : "не на связи"}</Pill>}
                  {m.status === "blocked" && <Pill tone="warning">заблокирован</Pill>}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  моментов {mine.length} · клипов {ready} · сообщений {m.messages_seen} · проверка {fmtAgo(m.observed_at)}
                </div>
              </div>
              <div className="flex items-center gap-1">
                {m.status === "stopped"
                  ? <Button size="sm" variant="secondary" onClick={() => act({ data: { id: m.id, action: "start" } }).then(refresh)}><Play className="h-3.5 w-3.5" /> Старт</Button>
                  : <Button size="sm" variant="secondary" onClick={() => act({ data: { id: m.id, action: "stop" } }).then(refresh)}><Square className="h-3.5 w-3.5" /> Стоп</Button>}
                <Button size="sm" variant="ghost" title="Удалить канал" onClick={async () => { if (!confirm(`Удалить канал ${m.channel_title || m.input}? Уже нарезанные клипы останутся.`)) return; try { await act({ data: { id: m.id, action: "archive" } }); toast.success("Канал удалён"); } catch (e) { toast.error((e as Error).message); } refresh(); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen((o) => ({ ...o, [m.id]: !isOpen }))} aria-expanded={isOpen}>
                  <ChevronDown className={cn("h-4 w-4 transition-transform", isOpen && "rotate-180")} />
                </Button>
              </div>
            </div>
            {(m.status_detail || m.observation_error) && <div className={cn("border-t border-border px-4 py-2 text-xs", m.status === "blocked" ? "text-warning" : "text-muted-foreground")}>{[m.status_detail, m.observation_error].filter(Boolean).join(" · ")}</div>}

            {isOpen && (
              <div className="space-y-4 border-t border-border bg-background/40 px-4 py-4">
                <div className="space-y-2">
                  <div className="label-xs">Запись видео</div>
                  <RecorderRow m={m} rights={!!swRights[m.id]} setRights={(v) => setSwRights((x) => ({ ...x, [m.id]: v }))}
                    onSwitch={async (md) => { try { await switchMode({ data: { id: m.id, media_mode: md, rights: md === "timestamp_only" || !!swRights[m.id] } }); refresh(); } catch (e) { toast.error((e as Error).message); } }} />
                  {m.platform === "youtube" && <TabCapture monitorId={m.id} />}
                  <p className="text-[11px] text-muted-foreground">
                    Экран: {!sc.length ? (m.media_mode === "recorder" ? "ждёт кадров от рекордера" : "кадры берутся только из записи рекордера")
                      : sc.slice(0, 4).map((x) => `${t(x.frame_at)} ${x.activity === "unavailable" ? "недоступно" : `${x.game ?? "игра не определена"} · ${x.activity}`}${x.switched_from ? ` (смена с ${x.switched_from})` : ""}`).join(" ← ")}
                    {" · порог чата "}{(m.stats as unknown as { threshold?: number } | null)?.threshold ?? "—"}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <div className="label-xs">Моменты ({mine.length})</div>
                  {!mine.length && <p className="text-xs text-muted-foreground">Всплесков пока нет (первые ~60 с — калибровка порога).</p>}
                  <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
                    {mine.slice(0, 30).map((h) => {
                      const s = HS[h.status] ?? { label: h.status, tone: "muted" as Tone };
                      return (
                        <div key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
                          <span className="font-mono">{t(h.peak_at)}</span>
                          <Pill tone={s.tone}>{s.label}</Pill>
                          <span className="text-muted-foreground">{h.trigger === "speech" ? "речь" : `${h.chatters} зрит. · ${h.emotes} эмодзи`}{h.offset_s != null ? ` · ${Math.floor(Number(h.offset_s) / 60)}:${String(Math.floor(Number(h.offset_s) % 60)).padStart(2, "0")} от начала` : ""}</span>
                          {(h.reason || h.detail) && <span className="min-w-0 flex-1 truncate text-muted-foreground" title={h.reason ?? h.detail ?? ""}>{h.reason ?? h.detail}</span>}
                          {h.status === "done" && <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => download(h.id)}><Download className="h-3.5 w-3.5" /> MP4</Button>}
                        </div>
                      );
                    })}
                  </div>
                  {mine.length > 30 && <p className="text-[11px] text-muted-foreground">Показаны последние 30. Все готовые клипы — в разделе «Клипы».</p>}
                </div>
              </div>
            )}
          </article>
        );
      })}

      {archived.length > 0 && (
        <details className="panel px-4 py-3 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Архив каналов ({archived.length})</summary>
          <div className="mt-2 space-y-1">{archived.map((m) => <div key={m.id} className="text-xs text-muted-foreground">{m.channel_title || m.input} · {m.platform}</div>)}</div>
        </details>
      )}
    </div>
  );
}

type RecorderState = { at: string; buffer_s: number; ready: boolean; error: string | null; version?: string; quality?: string | null; last_segment_at?: string | null; capture_state?: string; retry_at?: string | null };
const ago = (iso: string) => Math.round((Date.now() - Date.parse(iso)) / 1000);
/** In-place switch timestamp_only ⇄ recorder (peaks are kept) and the recorder's heartbeat/buffer/errors. */
function RecorderRow({ m, rights, setRights, onSwitch }: { m: { media_mode: string; recorder_state: unknown }; rights: boolean; setRights: (v: boolean) => void; onSwitch: (mode: "timestamp_only" | "recorder") => void }) {
  const rs = m.recorder_state as RecorderState | null;
  if (m.media_mode === "timestamp_only") return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5 text-xs">
      <span className="text-muted-foreground">Сейчас сохраняются только таймкоды.</span>
      <label className="flex items-center gap-1"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />это мой эфир или есть разрешение на запись</label>
      <Button size="sm" variant="secondary" disabled={!rights} onClick={() => onSwitch("recorder")}>Включить рекордер</Button>
    </div>);
  if (m.media_mode !== "recorder") return null;
  const age = rs ? ago(rs.at) : null; const online = recorderHealth(rs).heartbeat === "fresh";
  return (
    <div className="space-y-1 rounded-md border border-border p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={online ? "primary" : "warning"}>{rs ? (online ? `на связи · ${age} с назад` : `нет связи ${Math.round((age ?? 0) / 60)} мин`) : "ещё не подключался"}</Pill>
        {rs && online && <span className="text-muted-foreground">буфер {Math.floor(rs.buffer_s / 60)}:{String(Math.floor(rs.buffer_s % 60)).padStart(2, "0")} · {rs.ready ? "готов резать" : "набирает буфер"}{rs.quality ? ` · ${rs.quality}` : ""}{rs.last_segment_at ? ` · сегмент ${t(rs.last_segment_at)}` : ""}</span>}
        <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => onSwitch("timestamp_only")}>Только таймкоды</Button>
      </div>
      {!rs && <p className="text-muted-foreground">Запустите рекордер на компьютере — инструкция в «Настройки → Рекордер».</p>}
      {!online && rs && <p className="text-warning">Проверьте, что рекордер запущен, адрес приложения и токен верны.</p>}
      {rs?.error && <p className="text-warning">{rs.error}</p>}
    </div>);
}

/** Recorder install + worker/Phil tokens. Lives in Settings; shown once, not on every channel. */
export function RecorderSetup() {
  const philToken = useServerFn(createPhilClipToken); const mkToken = useServerFn(createWorkerToken); const revoke = useServerFn(revokeWorkerTokens);
  const [token, setToken] = useState("");
  return (
    <div className="space-y-3 text-sm">
      <ol className="list-decimal space-y-2 pl-5 text-muted-foreground">
        <li>Установите Streamlink для Windows (в нём уже есть ffmpeg). Python возьмётся системный или встроенный в Streamlink.</li>
        <li>Скачайте запуск рекордера и откройте файл двойным щелчком — он сам скачает актуальный рекордер.
          <div className="mt-1.5"><Button size="sm" variant="secondary" onClick={() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([buildWindowsLauncher(window.location.origin)], { type: "application/octet-stream" })); a.download = "inverk-recorder.bat"; a.click(); }}><Download className="h-4 w-4" /> inverk-recorder.bat</Button></div>
        </li>
        <li>Создайте токен и вставьте его в окно рекордера, когда он попросит. Новый токен: запуск с параметром <span className="font-mono">--reset-token</span>. macOS/Linux: <a className="underline" href="/recorder/recorder.py" download>recorder.py</a> (нужны Python 3, ffmpeg, streamlink).</li>
      </ol>
      <div className="rounded-md border border-border p-2.5 text-xs">
        <div className="font-medium text-foreground">Рекордер на VPS (служба inverk-recorder)</div>
        <p className="mt-1 text-muted-foreground">Обновление до последней версии — одна команда по SSH; конфигурация и токен сохраняются, старый скрипт остаётся как .bak:</p>
        <code className="mt-1.5 block break-all rounded bg-background/60 px-2 py-1.5 font-mono">curl -fsSL {typeof window !== "undefined" ? window.location.origin : "https://inverk-clips.lovable.app"}/recorder/update-vps.sh | sudo bash</code>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={async () => { try { setToken((await mkToken()).token); } catch (e) { toast.error((e as Error).message); } }}>Токен рекордера</Button>
        <Button size="sm" variant="secondary" onClick={async () => { try { setToken((await philToken()).token); } catch (e) { toast.error((e as Error).message); } }}>Токен Фила для чтения клипов</Button>
        <Button size="sm" variant="ghost" onClick={async () => { if (!confirm("Отозвать все токены рекордера и Фила? Запущенный рекордер попросит новый.")) return; try { const r = await revoke(); setToken(""); toast.success(`Отозвано токенов: ${r.revoked}. Создайте новый и запустите рекордер с --reset-token`); } catch (e) { toast.error((e as Error).message); } }}>Отозвать все токены</Button>
      </div>
      {token && <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 font-mono text-xs"><span className="break-all">{token}</span>
        <Button size="sm" variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(token); setToken(""); toast.success("Токен скопирован и скрыт"); } catch { toast.error("Не удалось скопировать — выделите вручную"); } }}>Скопировать и скрыть</Button>
        <span className="font-sans text-warning">показан один раз</span></div>}
    </div>
  );
}
