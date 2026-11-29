import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Copy, Loader2, Play, RotateCcw, Save, Trash2 } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { PageHeader, Panel, Pill } from "@/components/layout/Page";
import { StylePreview, type DragTarget } from "@/components/style/StylePreview";
import { styleGet, styleSave, styleTestRender, styleTestStatus, type StyleSample } from "@/lib/style.functions";
import { DEFAULT_PACK_STYLE, DEFAULT_PRESET_ID, LIMITS, sanitizeStyle, type PackStyle, type StyleConfig } from "@/lib/pack-style";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/style")({
  head: () => ({ meta: [
    { title: "Оформление — Inverk Clips" }, { name: "description", content: "Заголовок, плашка канала и субтитры упакованных роликов." },
    { property: "og:title", content: "Оформление — Inverk Clips" }, { property: "og:description", content: "Билдер оформления роликов." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <StyleBuilder />}</AppShell>,
});

function StyleBuilder() {
  const get = useServerFn(styleGet), save = useServerFn(styleSave), qc = useQueryClient();
  const q = useQuery({ queryKey: ["pack-style"], queryFn: () => get() });
  const [cfg, setCfg] = useState<StyleConfig | null>(null);
  const [presetId, setPresetId] = useState(DEFAULT_PRESET_ID);
  const [sampleIx, setSampleIx] = useState(0);
  const [title, setTitle] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (q.data && !cfg) setCfg(q.data.config); }, [q.data, cfg]);

  const samples = q.data?.samples ?? [];
  const sample: StyleSample | null = samples[sampleIx] ?? null;
  useEffect(() => { setTitle(null); }, [sampleIx]);
  const shownTitle = title ?? sample?.title ?? ["ЗАГОЛОВОК КЛИПА", "ВТОРАЯ СТРОКА"];
  const preset = cfg?.presets.find((p) => p.id === presetId) ?? cfg?.presets[0];
  const style = preset?.style ?? DEFAULT_PACK_STYLE;
  const dirty = useMemo(() => Boolean(cfg && q.data && JSON.stringify(cfg) !== JSON.stringify(q.data.config)), [cfg, q.data]);
  const brandFont = q.data?.agent.fonts ?? true;

  const setStyle = (fn: (s: PackStyle) => PackStyle) => setCfg((c) => c && ({ ...c, presets: c.presets.map((p) => (p.id === preset?.id ? { ...p, style: sanitizeStyle(fn(p.style)) } : p)) }));
  const onDrag = (t: DragTarget, y: number) => setStyle((s) => ({ ...s, [t]: { ...s[t], y } }));

  const doSave = async () => {
    if (!cfg) return; setSaving(true);
    try { const r = await save({ data: { config: cfg } }); setCfg(r.config); await qc.invalidateQueries({ queryKey: ["pack-style"] }); toast.success("Оформление сохранено — новые упаковки получат его"); }
    catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  };
  const newPreset = () => {
    if (!cfg || !preset) return;
    const name = prompt("Название пресета", `${preset.name} (копия)`)?.trim(); if (!name) return;
    const id = `p${Date.now().toString(36)}`;
    setCfg({ ...cfg, presets: [...cfg.presets, { id, name: name.slice(0, 40), style: preset.style }] }); setPresetId(id);
  };
  const delPreset = () => {
    if (!cfg || !preset || preset.id === DEFAULT_PRESET_ID || !confirm(`Удалить пресет «${preset.name}»?`)) return;
    const by_category = Object.fromEntries(Object.entries(cfg.by_category).filter(([, v]) => v !== preset.id));
    setCfg({ ...cfg, presets: cfg.presets.filter((p) => p.id !== preset.id), by_category, default_id: cfg.default_id === preset.id ? DEFAULT_PRESET_ID : cfg.default_id });
    setPresetId(DEFAULT_PRESET_ID);
  };

  // Preview width follows the column.
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(340);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(240, Math.min(400, el.clientWidth)))); ro.observe(el); return () => ro.disconnect();
  }, []);

  if (q.isLoading || !cfg) return <div className="p-6 text-sm text-muted-foreground">Загрузка…</div>;
  return (
    <div>
      <PageHeader title="Оформление" description="Как выглядят упакованные ролики: заголовок, плашка канала и субтитры. Двигайте элементы прямо на превью."
        actions={<div className="flex gap-2">
          {dirty && <Pill tone="warning">не сохранено</Pill>}
          <Button size="sm" onClick={doSave} disabled={!dirty || saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Сохранить</Button>
        </div>} />
      <div className="grid gap-4 md:grid-cols-[minmax(260px,400px)_1fr]">
        <div className="space-y-3">
          <div ref={box} className="w-full"><StylePreview sample={sample} style={style} title={shownTitle} width={w} brandFont={brandFont} onDrag={onDrag} /></div>
          {samples.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {samples.map((s, i) => (
                <button key={s.job_id} onClick={() => setSampleIx(i)} className={cn("rounded border px-2 py-1 text-[11px]", i === sampleIx ? "border-primary bg-primary/10" : "border-border text-muted-foreground")}>
                  {s.channel ?? "клип"}{s.category ? ` · ${s.category}` : ""}{s.cam ? "" : " · без вебки"}
                </button>
              ))}
            </div>
          )}
          {sample && !sample.cam && <p className="text-[11px] text-muted-foreground">У этого клипа нет вебки: заголовок и субтитры стоят на фиксированных местах, от стиля берутся цвета и размеры.</p>}
          <TestRender sample={sample} style={style} title={title ?? undefined} agentOnline={q.data?.agent.online ?? false} />
        </div>

        <div className="space-y-4">
          <Panel title="Пресет" bodyClassName="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {cfg.presets.map((p) => (
                <button key={p.id} onClick={() => setPresetId(p.id)} className={cn("rounded-md border px-2.5 py-1 text-xs", p.id === preset?.id ? "border-primary bg-primary/10 font-medium" : "border-border text-muted-foreground")}>
                  {p.name}{p.id === cfg.default_id ? " · по умолчанию" : ""}
                </button>
              ))}
              <Button size="sm" variant="ghost" onClick={newPreset}><Copy className="h-3.5 w-3.5" /> Копия</Button>
              {preset && preset.id !== DEFAULT_PRESET_ID && <Button size="sm" variant="ghost" onClick={delPreset}><Trash2 className="h-3.5 w-3.5" /></Button>}
              <Button size="sm" variant="ghost" onClick={() => setStyle(() => DEFAULT_PACK_STYLE)} title="Вернуть исходный вид"><RotateCcw className="h-3.5 w-3.5" /> Сброс</Button>
            </div>
            <div className="grid gap-1.5">
              <div className="text-[11px] text-muted-foreground">Какой пресет для какой категории (остальным — «по умолчанию»):</div>
              {(q.data?.categories ?? []).map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2 text-xs">
                  <span>{c.name}</span>
                  <select className="h-7 rounded-md border border-border bg-background px-2 text-xs" value={cfg.by_category[c.id] ?? ""}
                    onChange={(e) => setCfg({ ...cfg, by_category: Object.fromEntries(Object.entries({ ...cfg.by_category, [c.id]: e.target.value }).filter(([, v]) => v)) })}>
                    <option value="">по умолчанию</option>
                    {cfg.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Заголовок" actions={<Switch checked={style.title.show} onCheckedChange={(v) => setStyle((s) => ({ ...s, title: { ...s.title, show: v } }))} />} bodyClassName="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              {[0, 1].map((i) => <Input key={i} className="h-8 text-xs" placeholder={`Строка ${i + 1} (только для превью)`} value={shownTitle[i] ?? ""}
                onChange={(e) => { const t = [...shownTitle]; t[i] = e.target.value.toUpperCase(); setTitle(t.slice(0, 2)); }} />)}
            </div>
            <Row label="Цвет строк"><Color v={style.title.color1} on={(c) => setStyle((s) => ({ ...s, title: { ...s.title, color1: c } }))} /><Color v={style.title.color2} on={(c) => setStyle((s) => ({ ...s, title: { ...s.title, color2: c } }))} /></Row>
            <Range label="Высота" v={style.title.y} lim={LIMITS.y} on={(y) => setStyle((s) => ({ ...s, title: { ...s.title, y } }))} />
            <Range label="Макс. размер" v={style.title.size} lim={LIMITS.titleSize} on={(size) => setStyle((s) => ({ ...s, title: { ...s.title, size } }))} hint="длинные строки уменьшаются сами" />
            <Range label="Обводка" v={style.title.outline} lim={LIMITS.outline} on={(outline) => setStyle((s) => ({ ...s, title: { ...s.title, outline } }))} />
            <Range label="Тень" v={style.title.shadow} lim={LIMITS.shadow} on={(shadow) => setStyle((s) => ({ ...s, title: { ...s.title, shadow } }))} />
            <Row label="Анимация появления"><Switch checked={style.title.pop} onCheckedChange={(pop) => setStyle((s) => ({ ...s, title: { ...s.title, pop } }))} /></Row>
          </Panel>

          <Panel title="Плашка канала" actions={<Switch checked={style.badge.show} onCheckedChange={(v) => setStyle((s) => ({ ...s, badge: { ...s.badge, show: v } }))} />} bodyClassName="space-y-3">
            <Row label="Цвет"><Color v={style.badge.color} on={(c) => setStyle((s) => ({ ...s, badge: { ...s.badge, color: c } }))} />
              <button className="text-[11px] text-muted-foreground underline" onClick={() => setStyle((s) => ({ ...s, badge: { ...s.badge, color: "#9146FF" } }))}>Twitch</button></Row>
            <Range label="Высота" v={style.badge.y} lim={LIMITS.y} on={(y) => setStyle((s) => ({ ...s, badge: { ...s.badge, y } }))} />
            <Range label="Размер" v={style.badge.size} lim={LIMITS.badgeSize} on={(size) => setStyle((s) => ({ ...s, badge: { ...s.badge, size } }))} />
          </Panel>

          <Panel title="Субтитры" actions={<Switch checked={style.captions.show} onCheckedChange={(v) => setStyle((s) => ({ ...s, captions: { ...s.captions, show: v } }))} />} bodyClassName="space-y-3">
            <Row label="Текст / подсветка слова"><Color v={style.captions.color} on={(c) => setStyle((s) => ({ ...s, captions: { ...s.captions, color: c } }))} /><Color v={style.captions.highlight} on={(c) => setStyle((s) => ({ ...s, captions: { ...s.captions, highlight: c } }))} /></Row>
            <Range label="Высота" v={style.captions.y} lim={LIMITS.y} on={(y) => setStyle((s) => ({ ...s, captions: { ...s.captions, y } }))} />
            <Range label="Размер" v={style.captions.size} lim={LIMITS.capSize} on={(size) => setStyle((s) => ({ ...s, captions: { ...s.captions, size } }))} />
            <Range label="Слов на экране" v={style.captions.maxWords} lim={LIMITS.maxWords} on={(maxWords) => setStyle((s) => ({ ...s, captions: { ...s.captions, maxWords } }))} />
          </Panel>
          {!brandFont && <p className="text-[11px] text-muted-foreground">На VPS пока нет фирменного шрифта: ролики рендерятся запасным. Обновите агента (Контроль → VPS).</p>}
        </div>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex items-center justify-between gap-3 text-xs"><span className="text-muted-foreground">{label}</span><div className="flex items-center gap-2">{children}</div></div>;
}
function Color({ v, on }: { v: string; on: (c: string) => void }) {
  return <input type="color" value={v} onChange={(e) => on(e.target.value.toUpperCase())} className="h-7 w-9 cursor-pointer rounded border border-border bg-transparent p-0.5" />;
}
function Range({ label, v, lim, on, hint }: { label: string; v: number; lim: readonly [number, number]; on: (n: number) => void; hint?: string }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex justify-between text-xs"><span className="text-muted-foreground">{label}{hint ? <span className="ml-1 text-[10px] opacity-70">({hint})</span> : null}</span><span className="tabular-nums">{v}</span></div>
      <Slider min={lim[0]} max={lim[1]} step={1} value={[v]} onValueChange={(x) => on(x[0] ?? v)} />
    </div>
  );
}

function TestRender({ sample, style, title, agentOnline }: { sample: StyleSample | null; style: PackStyle; title?: string[] | undefined; agentOnline: boolean }) {
  const run = useServerFn(styleTestRender), status = useServerFn(styleTestStatus);
  const [job, setJob] = useState<{ cmdId: string; path: string; at: number } | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!job) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const r = await status({ data: { cmdId: job.cmdId, path: job.path } });
        if (r.state === "done") { setUrl(r.url); setJob(null); return; }
        if (r.state === "failed") { setErr(r.error); setJob(null); return; }
      } catch (e) { setErr((e as Error).message); setJob(null); return; }
      setTimeout(tick, 4000);
    };
    void tick(); return () => { stop = true; };
  }, [job, status]);
  const go = async () => {
    if (!sample) return; setErr(null); setUrl(null);
    try { const r = await run({ data: { jobId: sample.job_id, style, ...(title ? { title } : {}) } }); setJob({ ...r, at: Date.now() }); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <Panel title="Проверка на настоящем клипе" description="Сервер отрендерит этот клип с текущими настройками — так он выйдет в TikTok. Ничего не публикуется." bodyClassName="space-y-2">
      <Button size="sm" onClick={go} disabled={!sample || Boolean(job) || !agentOnline}>
        {job ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {job ? "Рендерится… (1–3 мин)" : "Отрендерить пробник"}
      </Button>
      {!agentOnline && <p className="text-[11px] text-muted-foreground">VPS не на связи — пробный рендер недоступен.</p>}
      {err && <p className="text-xs text-destructive">{err}</p>}
      {url && <video src={url} controls playsInline className="w-full max-w-[400px] rounded-lg bg-black" />}
    </Panel>
  );
}
