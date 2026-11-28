import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Upload, Link2, Play, Pause, Square, RotateCcw, Sparkles, Download, Check, Clapperboard, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { addUrlSource, saveStoryFeedback, setJobBudget, createJob, getOutputUrl, jobAction, pickClip as pickClipFn, selectCandidates } from "@/lib/jobs.functions";
import { LANGS, MODES, PERMISSIONS, stagesFor, isReady } from "@/lib/job-meta";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { useEvents, useSources, type Job } from "@/hooks/use-jobs";
import { StatusBadge } from "./AppShell";
import { useOutputUrl } from "./useOutputUrl";

function Seg<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: readonly { key: T; label: string }[] }) {
  return (
    <div className="flex rounded-md border border-border bg-muted p-0.5">
      {items.map((i) => (
        <Button variant="ghost" key={i.key} type="button" onClick={() => onChange(i.key)}
          className={`flex-1 rounded px-2 py-1.5 text-xs font-medium transition-colors ${value === i.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
          {i.label}
        </Button>
      ))}
    </div>
  );
}

/** New-video form. Rendered inside the "Новый ролик" sheet on the Ролики page. */
export function CreateForm({ userId, onCreated }: { userId: string; onCreated?: ((id: string) => void) | undefined }) {
  const qc = useQueryClient();
  const sources = (useSources(true).data ?? []).filter((s) => s.status === "ready");

  const [mode, setMode] = useState<"niche" | "link" | "mixed">("niche");
  const [prompt, setPrompt] = useState("Сделай 40-секундный ролик про детали GTA V с английской озвучкой");
  const [language, setLanguage] = useState<"en" | "ru" | "uk">("en");
  const [seconds, setSeconds] = useState(40);
  const [audioMode, setAudioMode] = useState<"voiceover" | "original">("voiceover");
  const [review, setReview] = useState(true);
  const [approveSources, setApproveSources] = useState(true);
  const [route, setRoute] = useState<"clip" | "compose" | "story">("clip");
  const [storyMode, setStoryMode] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [permission, setPermission] = useState<"owned" | "licensed" | "permitted" | "unknown">("owned");
  const [busy, setBusy] = useState<string | null>(null);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());

  const create = useServerFn(createJob);
  const addUrl = useServerFn(addUrlSource);

  async function upload(file: File) {
    if (!/^video\/(mp4|quicktime)$/.test(file.type)) { toast.error("Нужен MP4 или MOV"); return; }
    if (file.size > 200 * 1024 * 1024) { toast.error("Максимум 200 МБ"); return; }
    setBusy("upload");
    const path = `${userId}/${crypto.randomUUID()}.${file.type === "video/mp4" ? "mp4" : "mov"}`;
    const { error } = await supabase.storage.from("footage").upload(path, file, { contentType: file.type });
    if (error) { setBusy(null); toast.error(error.message); return; }
    const { data, error: e2 } = await supabase.from("sources").insert({ user_id: userId, kind: "upload", storage_path: path, title: file.name, mime: file.type, bytes: file.size, permission }).select("id").single();
    setBusy(null);
    if (e2) { toast.error(e2.message); return; }
    setSourceId(data.id); qc.invalidateQueries({ queryKey: ["sources"] }); toast.success("Видео загружено");
  }
  async function attachUrl() {
    setBusy("url");
    try {
      const s = await addUrl({ data: { url, permission, note: "" } });
      qc.invalidateQueries({ queryKey: ["sources"] });
      if (s.status === "ready") { setSourceId(s.id); setUrl(""); toast.success("Прямое видео подключено"); }
      else toast.warning(s.status_note);
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  }
  async function submit() {
    setBusy("create");
    try {
      const r = await create({ data: { idempotencyKey: idemKey, mode, prompt, language, targetSeconds: seconds, audioMode, reviewBeforeRender: review, approveSources, route: mode !== "link" && storyMode ? "story" : route === "story" ? "clip" : route, nicheId: null, sourceId: storyMode && mode !== "link" ? null : sourceId, ...(storyMode && mode !== "link" ? { language: "en" as const, targetSeconds: 20, audioMode: "voiceover" as const } : {}) } });
      onCreated?.(r.id); setIdemKey(crypto.randomUUID());
      qc.invalidateQueries({ queryKey: ["jobs"] });
      toast.success(r.duplicate ? "Эта задача уже создана" : "Задача запущена");
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  }

  const story = mode !== "link" && storyMode;
  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-5 overflow-y-auto pb-4">
        <Field label="Откуда материал">
          <Seg value={mode} onChange={setMode} items={MODES} />
        </Field>
        <Field label="Что сделать">
          <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} className="resize-none text-sm" placeholder="Например: 40-секундный ролик про детали GTA V с английской озвучкой" />
        </Field>
        {mode !== "link" ? (
          <Field label="Способ" hint={storyMode ? "ИИ придумает 3 сюжета, выберет сильнейший, проверит план, затем: диктор → кадры → 4 анимированных шота по 5 с → звуки → микс. Около 20 с, английская озвучка, лимит $3 на задачу (fal.ai)." : undefined}>
            <Seg value={storyMode ? "story" : "footage"} onChange={(v) => setStoryMode(v === "story")} items={[{ key: "footage", label: "Из футажа" }, { key: "story", label: "Сюжет (ИИ-анимация)" }] as const} />
          </Field>
        ) : (
          <Field label="Способ" hint={route === "clip" ? "Моменты по речи с таймкодами и доступным кадрам. Центрированное 9:16, субтитры. Оплата по использованию fal.ai / Atlas Cloud." : "Ручная сборка выбранного файла с ИИ-озвучкой и субтитрами. Нарезка по отрезкам, без анализа содержания."}>
            <Seg value={route} onChange={setRoute} items={[{ key: "clip", label: "ИИ-нарезка" }, { key: "compose", label: "Сборка" }] as const} />
          </Field>
        )}
        {!story && (
          <Field label="Футаж" hint={mode !== "link" ? "Поиск идёт в вашей библиотеке; геймплей нужен с разрешением." : undefined}>
            <div className="space-y-2">
              <select value={sourceId ?? ""} onChange={(e) => setSourceId(e.target.value || null)} className="w-full rounded-md border border-input bg-background px-2 py-2 text-sm">
                <option value="">— без футажа —</option>
                {sources.map((s) => <option key={s.id} value={s.id}>{s.title} · {s.kind === "upload" ? "файл" : "ссылка"}</option>)}
              </select>
              <details className="rounded-md border border-border p-2.5">
                <summary className="cursor-pointer text-xs text-muted-foreground">Добавить новый футаж</summary>
                <div className="mt-2 space-y-2">
                  <div className="text-[11px] text-muted-foreground">Права на материал</div>
                  <Seg value={permission} onChange={setPermission} items={PERMISSIONS.filter((p) => p.key !== "unknown")} />
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-border px-3 py-3 text-xs text-muted-foreground hover:border-primary hover:text-foreground">
                    <Upload className="h-4 w-4" /> {busy === "upload" ? "Загрузка…" : "Загрузить MP4/MOV (до 200 МБ)"}
                    <input type="file" accept="video/mp4,video/quicktime" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
                  </label>
                  <div className="flex gap-2">
                    <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/video.mp4" className="text-xs" />
                    <Button size="sm" variant="secondary" disabled={!url || busy === "url"} onClick={attachUrl}><Link2 className="h-4 w-4" /> Добавить</Button>
                  </div>
                </div>
              </details>
            </div>
          </Field>
        )}
        {!story && (
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Язык"><Seg value={language} onChange={setLanguage} items={LANGS} /></Field>
            <Field label="Звук"><Seg value={audioMode} onChange={setAudioMode} items={[{ key: "voiceover", label: "ИИ-озвучка" }, { key: "original", label: "Оригинал" }] as const} /></Field>
          </div>
        )}
        {!story && (
          <div className="space-y-2">
            <div className="flex justify-between"><span className="label-xs">Длительность</span><span className="font-mono text-xs text-primary">{seconds} с</span></div>
            <Slider min={15} max={90} step={5} value={[seconds]} onValueChange={(v) => setSeconds(v[0] ?? 40)} />
          </div>
        )}
        <div className="space-y-2 rounded-md border border-border p-3">
          {mode !== "link" && <label className="flex items-center justify-between gap-3 text-sm"><span>Утвердить найденный футаж</span><Switch checked={approveSources} onCheckedChange={setApproveSources} /></label>}
          <label className="flex items-center justify-between gap-3 text-sm"><span>{mode === "link" && route === "clip" ? "Проверить выбранный клип перед сохранением" : "Проверить сценарий перед рендером"}</span><Switch checked={review} onCheckedChange={setReview} /></label>
        </div>
      </div>
      <Button onClick={submit} disabled={busy === "create" || !prompt.trim()} className="glow w-full">
        <Sparkles className="h-4 w-4" /> {busy === "create" ? "Создаю…" : "Создать ролик"}
      </Button>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return <div className="space-y-1.5"><div className="label-xs">{label}</div>{children}{hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}</div>;
}

export function Preview({ job, className }: { job: Job | null; className?: string | undefined }) {
  const url = useOutputUrl(job && isReady(job.status) ? job.id : null, false);
  return (
    <div className={cn("relative aspect-[9/16] w-full overflow-hidden rounded-xl border border-border bg-sidebar", className)}>
      {url ? <video key={url} src={url} controls playsInline className="h-full w-full object-contain" /> : (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          {!job && <><Clapperboard className="h-8 w-8 text-muted-foreground" /><p className="text-sm text-muted-foreground">Здесь появится готовый MP4 1080×1920</p></>}
          {job && ["queued", "running"].includes(job.status) && <><span className="pulse-dot h-3 w-3 rounded-full bg-primary" /><p className="text-sm">{stagesFor(job.route).find((s) => s.key === job.stage)?.label}…</p></>}
          {job && ["failed", "blocked"].includes(job.status) && <><AlertTriangle className="h-8 w-8 text-warning" /><p className="text-sm text-muted-foreground">{job.error}</p></>}
          {job && job.status === "review" && <p className="text-sm text-warning">{(job.plan as any)?.gap ?? "Ждёт вашей проверки справа →"}</p>}
          {job && ["paused", "cancelled"].includes(job.status) && <p className="text-sm text-muted-foreground">{job.status === "paused" ? "На паузе" : "Отменено"}</p>}
        </div>
      )}
    </div>
  );
}

export function JobDetails({ job }: { job: Job }) {
  const qc = useQueryClient();
  const events = useEvents(job.id).data ?? [];
  const act = useServerFn(jobAction);
  const dl = useServerFn(getOutputUrl);
  const selCands = useServerFn(selectCandidates);
  const pick = useServerFn(pickClipFn);
  const sendFeedback = useServerFn(saveStoryFeedback);
  const [feedback, setFeedback] = useState("");
  const saveBudget = useServerFn(setJobBudget);
  const [budget, setBudget] = useState("");
  const [script, setScript] = useState(job.script ?? "");
  const [caption, setCaption] = useState(job.caption ?? "");
  useEffect(() => { setScript(job.script ?? ""); setCaption(job.caption ?? ""); }, [job.id, job.script, job.caption]);
  const plan = (job.plan ?? {}) as any;
  const STAGES = stagesFor(job.route);
  const stageIdx = useMemo(() => STAGES.findIndex((s) => s.key === job.stage), [STAGES, job.stage]);

  async function run(action: "cancel" | "pause" | "resume" | "retry" | "regenerate" | "approve" | "rerender") {
    let confirmResubmit: boolean | undefined;
    if (action === "retry" && Object.values((job.plan as any)?.provider_tasks ?? {}).some((t: any) => t.state === "submitting" && !t.id)) {
      confirmResubmit = window.confirm("Исход прошлой платной отправки неизвестен — провайдер мог уже принять задачу. Проверьте его кабинет. Повторная отправка может списать оплату дважды. Отправить снова?");
      if (!confirmResubmit) return;
    }
    try { await act({ data: { jobId: job.id, action, confirmResubmit } }); qc.invalidateQueries({ queryKey: ["jobs"] }); qc.invalidateQueries({ queryKey: ["events"] }); }
    catch (e) { toast.error((e as Error).message); }
  }
  async function toggleCandidate(i: number) {
    const selected = (plan.candidates as any[]).map((c, k) => (k === i ? !c.selected : c.selected) ? k : -1).filter((k) => k >= 0);
    try { await selCands({ data: { jobId: job.id, selected } }); qc.invalidateQueries({ queryKey: ["jobs"] }); } catch (e) { toast.error((e as Error).message); }
  }
  async function pickClip(i: number) {
    try { await pick({ data: { jobId: job.id, index: i } }); } catch (e) { return void toast.error((e as Error).message); }
    qc.invalidateQueries({ queryKey: ["jobs"] });
    if (job.status === "succeeded") toast.message("Клип выбран — нажмите «Перерендер», чтобы сохранить его (с новой оплатой обработки)");
  }
  async function save() {
    const { error } = await supabase.from("jobs").update({ script, caption }).eq("id", job.id);
    if (error) toast.error(error.message); else { toast.success("Сохранено"); qc.invalidateQueries({ queryKey: ["jobs"] }); }
  }
  async function download() {
    try { const { url } = await dl({ data: { jobId: job.id, download: true } }); window.location.href = url; } catch (e) { toast.error((e as Error).message); }
  }
  const active = ["queued", "running"].includes(job.status);

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="truncate text-sm font-bold">{plan.title ?? "Ролик"}</h2><p className="truncate text-xs text-muted-foreground">{job.prompt}</p></div>
        <StatusBadge status={job.status} />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {isReady(job.status) && <Button size="sm" onClick={download}><Download className="h-4 w-4" /> Скачать MP4</Button>}
        {job.status === "review" && <Button size="sm" onClick={() => run("approve")}><Check className="h-4 w-4" /> {job.stage === "plan" ? "Утвердить футаж" : job.stage === "finalize" ? "Сохранить клип" : "Рендерить"}</Button>}
        {active && <Button size="sm" variant="secondary" onClick={() => run("pause")}><Pause className="h-4 w-4" /> Пауза</Button>}
        {job.status === "paused" && <Button size="sm" variant="secondary" onClick={() => run("resume")}><Play className="h-4 w-4" /> Продолжить</Button>}
        {job.workflow_version === 2 && ["failed", "blocked", "cancelled"].includes(job.status) && <Button size="sm" variant="secondary" onClick={() => run("retry")}><RotateCcw className="h-4 w-4" /> Повторить шаг</Button>}
        {job.workflow_version === 2 && job.plan && job.route !== "clip" && !active && <Button size="sm" variant="secondary" onClick={() => run("regenerate")}><Sparkles className="h-4 w-4" /> Новый сценарий</Button>}
        {job.workflow_version === 2 && ["succeeded", "failed"].includes(job.status) && job.script && <Button size="sm" variant="secondary" onClick={() => confirm(job.route === "clip" ? "Собрать выбранный момент заново?" : "Новая обработка спишет оплату провайдеров. Продолжить?") && run("rerender")}><Clapperboard className="h-4 w-4" /> {job.route === "clip" ? "Сохранить клип" : "Перерендер"}</Button>}
        {["queued", "running", "review", "paused", "blocked"].includes(job.status) && <Button size="sm" variant="destructive" onClick={() => run("cancel")}><Square className="h-4 w-4" /> Стоп</Button>}
      </div>
      {job.workflow_version !== 2 && <p className="text-xs text-warning">История старого провайдера. Готовый файл сохранён; для новой обработки создайте задачу.</p>}
      {job.error && <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs">{job.error}</div>}

      {(() => {
        const finished = isReady(job.status);
        const pct = finished ? 100 : Math.max(0, Math.round((Math.max(0, stageIdx) / Math.max(1, STAGES.length)) * 100));
        const cur = STAGES[stageIdx]?.label ?? (finished ? "Готово" : "—");
        return (
          <details className="rounded-md border border-border p-3">
            <summary className="flex cursor-pointer list-none flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium">{finished ? "Готово" : `Этап ${Math.max(1, stageIdx + 1)} из ${STAGES.length}: ${cur}`}</span>
                <span className="text-muted-foreground">все этапы ▾</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${job.status === "failed" ? "bg-destructive" : finished ? "bg-primary" : active ? "bg-info" : "bg-warning"}`} style={{ width: `${pct}%` }} />
              </div>
            </summary>
            <ol className="mt-3 space-y-1">
              {STAGES.map((st, i) => {
                const done = finished || i < stageIdx;
                const now = i === stageIdx && !finished;
                return (
                  <li key={st.key} className="flex items-center gap-2 text-xs">
                    <span className={`h-2 w-2 rounded-full ${done ? "bg-primary" : now ? (active ? "pulse-dot bg-info" : job.status === "failed" ? "bg-destructive" : "bg-warning") : "bg-muted"}`} />
                    <span className={done || now ? "text-foreground" : "text-muted-foreground"}>{st.label}</span>
                  </li>
                );
              })}
            </ol>
          </details>
        );
      })()}

        {job.route === "story" && job.workflow_version === 2 && !["succeeded", "cancelled"].includes(job.status) && <div className="space-y-1.5 rounded-md border border-border p-2.5 text-xs">
          <div className="label-xs">Лимит расходов (USD)</div>
          <p className="font-mono text-[11px] text-muted-foreground">Потрачено ~${Number(plan.spend_usd ?? 0).toFixed(2)} · текущий лимит ${Number(plan.budget_usd ?? 0).toFixed(2)}</p>
          <div className="flex gap-1.5">
            <Input type="number" step="0.5" min={0} max={20} value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="Новый лимит, $" className="h-8 text-xs" />
            <Button size="sm" variant="outline" disabled={!budget} onClick={async () => { try { const r = await saveBudget({ data: { jobId: job.id, budgetUsd: Number(budget) } }); setBudget(""); toast.success(r.resumed ? "Лимит сохранён, задача продолжается" : "Лимит сохранён"); qc.invalidateQueries({ queryKey: ["jobs"] }); qc.invalidateQueries({ queryKey: ["events"] }); } catch (e) { toast.error((e as Error).message); } }}>Сохранить и продолжить</Button>
          </div>
        </div>}
      {job.route === "story" && plan.story_summary && (
        <div className="space-y-1.5 rounded-md border border-border p-2.5 text-xs">
          <div className="label-xs">Сюжет · калибровка {plan.calibration_version}</div>
          <p>{plan.story_summary.synopsis}</p>
          <p><span className="text-muted-foreground">Крючок:</span> {plan.story_summary.hook_promise}</p>
          <p><span className="text-muted-foreground">Развязка (скрыта до финала):</span> {plan.story_summary.payoff}</p>
          <p className="text-muted-foreground">Почему выбран: {plan.story_summary.reason}</p>
          <p className="font-mono text-[11px] text-muted-foreground">Расход ~${Number(plan.spend_usd ?? 0).toFixed(2)} из ${Number(plan.budget_usd ?? 0).toFixed(2)}{plan.mix_stats ? ` · голос ${plan.mix_stats.voiceRmsDb.toFixed(0)} dB / эффекты ${plan.mix_stats.sfxUnderVoiceDb.toFixed(0)} dB` : ""}</p>
          {[...(plan.frames ?? []), ...(plan.shots ?? [])].some((x: any) => x?.defects?.length) && <p className="text-warning">Замечены дефекты: {[...(plan.frames ?? []), ...(plan.shots ?? [])].flatMap((x: any) => x?.defects ?? []).slice(0, 4).join("; ")}</p>}
          {job.status === "succeeded" && <div className="flex gap-1.5 pt-1">
            <Input value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="Отзыв для следующих сюжетов" className="h-8 text-xs" />
            <Button size="sm" variant="outline" disabled={feedback.trim().length < 2} onClick={async () => { try { await sendFeedback({ data: { jobId: job.id, text: feedback } }); setFeedback(""); toast.success("Отзыв учтётся в следующих сюжетах"); } catch (e) { toast.error((e as Error).message); } }}>Отправить</Button>
          </div>}
        </div>
      )}
      {job.plan && (
        <div className="space-y-2">
          <div className="label-xs">{job.route === "clip" ? "Транскрипт клипа" : "Сценарий озвучки"}</div>
          <Textarea value={script} onChange={(e) => setScript(e.target.value)} rows={5} className="text-xs" />
          <div className="label-xs">Подпись для TikTok</div>
          <Textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} className="text-xs" />
          <Button size="sm" variant="outline" onClick={save} disabled={script === (job.script ?? "") && caption === (job.caption ?? "")}>Сохранить правки</Button>
          {plan.clip_length && <p className="font-mono text-[11px] text-muted-foreground">Фрагмент: {Number(plan.clip_start).toFixed(1)}–{(Number(plan.clip_start) + Number(plan.clip_length)).toFixed(1)} с · {plan.selection_note}</p>}
        </div>
      )}
      {plan.gap && <div className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">{plan.gap}</div>}
      {plan.candidates?.length > 0 && job.route !== "clip" && (
        <div className="space-y-1.5">
          <div className="label-xs">Футаж-кандидаты {job.status === "review" && job.stage === "plan" && "— отметьте и утвердите"}</div>
          {plan.candidates.map((c: any, i: number) => (
            <label key={c.source_id} className={`flex gap-2 rounded border p-1.5 text-xs ${c.selected ? "border-primary/60" : "border-border"}`}>
              <input type="checkbox" checked={c.selected} disabled={!(job.status === "review" && job.stage === "plan")} onChange={() => toggleCandidate(i)} />
              {c.preview && <img src={c.preview} alt="" className="h-12 w-8 shrink-0 rounded object-cover" />}
              <span className="min-w-0"><span className="block truncate">{c.title}</span>
                <span className="block text-[10px] text-muted-foreground">{c.provider} · {c.license} · релевантность {Math.round(c.score * 100)}%</span>
                {c.reason && <span className="block text-[10px] text-muted-foreground">{c.reason}</span>}</span>
            </label>
          ))}
        </div>
      )}
      {plan.moments?.length > 0 && (
        <div className="space-y-1.5">
          <div className="label-xs">Моменты по содержанию</div>
          {plan.moments.map((c: any, i: number) => (
            <button key={i} type="button" onClick={() => pickClip(i)} disabled={job.status !== "review"} className={`block w-full rounded border p-2 text-left text-xs ${plan.chosen_clip === i ? "border-primary" : "border-border"}`}>
              <b>{i + 1}. {c.title}</b> <span className="font-mono text-muted-foreground">{Math.round(c.durationS)} с · {c.start.toFixed(1)} с</span>
              <span className="mt-0.5 block line-clamp-2 text-[11px] text-muted-foreground">{c.transcript}</span>
            </button>
          ))}
        </div>
      )}
      {plan.research?.length > 0 && (
        <details className="text-xs"><summary className="label-xs cursor-pointer">Найденные источники ({plan.research.length})</summary>
          {plan.research.map((r: any) => <a key={r.url} href={r.url} target="_blank" rel="noreferrer noopener" className="mt-1 block truncate text-info underline">{r.title || r.url}</a>)}
        </details>
      )}
      {plan.claims?.length > 0 && (
        <div className="space-y-1.5">
          <div className="label-xs">Факты и источники</div>
          {plan.claims.map((c: any, i: number) => (
            <div key={i} className="rounded border border-border p-2 text-xs">
              <span className={c.status === "sourced" ? "text-primary" : "text-warning"}>{c.status === "sourced" ? "● источник" : "● проверить"}</span> {c.claim}
              {c.source_url && <a href={c.source_url} target="_blank" rel="noreferrer noopener" className="block truncate text-info underline">{c.source_url}</a>}
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">Каждый факт привязан к результату веб-поиска; факты без найденного источника удалены.</p>
        </div>
      )}
      <details className="space-y-1" open={job.status === "failed" || job.status === "blocked"}>
        <summary className="label-xs cursor-pointer">Журнал ({events.length})</summary>
        {events.map((e) => (
          <div key={e.id} className="flex gap-2 text-[11px]">
            <span className="shrink-0 font-mono text-muted-foreground">{new Date(e.created_at).toLocaleTimeString("ru")}</span>
            <span className={e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-warning" : ""}>{e.message}{e.duration_ms ? ` · ${(e.duration_ms / 1000).toFixed(1)} с` : ""}</span>
          </div>
        ))}
      </details>
      {isReady(job.status) && <div className="rounded-md border border-border p-2.5 text-xs text-muted-foreground">Отправить в TikTok можно на странице <Link to="/control" className="text-primary underline">TikTok и VPS</Link> через Buffer.</div>}
    </div>
  );
}
