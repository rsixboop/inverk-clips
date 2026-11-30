import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { FlaskConical, Save } from "lucide-react";
import { aiStatus, aiSaveSettings, benchPlan, benchRun } from "@/lib/ai.functions";
import { Panel, Pill } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Item = { id: string; clip_id: string; model: string; task: string; status: string; output?: unknown; error?: string; cost_usd?: number; ms?: number; json_ok?: boolean };
const TASK_LABEL: Record<string, string> = { scene: "кадр сцены", event: "событие", dialogue: "диалог", describe: "описание клипа", plan: "планирование", news: "новости", translate: "перевод", benchmark: "тест", layout: "раскладка", caption: "подпись", category: "игра клипа", safety: "проверка наготы", moment: "оценка момента", whisper_live: "распознавание речи в эфире", whisper_clip: "субтитры клипа" };
const short = (m: string) => m.replace(/^google\//, "");
const usd = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;

export function AiPanel() {
  const status = useServerFn(aiStatus); const save = useServerFn(aiSaveSettings); const plan = useServerFn(benchPlan); const run = useServerFn(benchRun);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ai-status"], queryFn: () => status(), refetchInterval: 15000 });
  const d = q.data;
  const [vision, setVision] = useState(""); const [text, setText] = useState(""); const [cap, setCap] = useState("");
  useEffect(() => { if (d && !vision) { setVision(d.settings.vision_model); setText(d.settings.text_model); setCap(String(d.settings.daily_cap_usd)); } }, [d, vision]);

  const [models, setModels] = useState<string[]>([]);
  useEffect(() => { if (d && !models.length) setModels(d.models); }, [d, models.length]);
  const [running, setRunning] = useState(false); const stop = useRef(false);
  const items = (d?.bench.items ?? []) as Item[];

  async function startBench() {
    setRunning(true); stop.current = false;
    try {
      const p = await plan({ data: { models, clips: 11 } });
      toast.message(`Тест: ${p.clips} клипов × ${models.length} моделей`);
      // Fetch the pending list, then run 3 at a time; the server claims each item and enforces the $5 cap.
      const fresh = await status(); const pending = (fresh.bench.items as Item[]).filter((i) => i.status === "pending" && models.includes(i.model)).map((i) => i.id);
      let k = 0;
      const worker = async () => {
        while (!stop.current && k < pending.length) {
          const id = pending[k++]!;
          try { const r = await run({ data: { id } }); if ("stopped" in r && r.stopped) { stop.current = true; toast.warning(r.reason); } }
          catch (e) { toast.error((e as Error).message); }
          qc.invalidateQueries({ queryKey: ["ai-status"] });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      toast.success("Тест завершён");
    } finally { setRunning(false); qc.invalidateQueries({ queryKey: ["ai-status"] }); }
  }

  const agg = useMemo(() => {
    const m = new Map<string, { done: number; err: number; usd: number; ms: number; json: number; n: number }>();
    for (const i of items) {
      const k = `${i.model}|${i.task}`; const a = m.get(k) ?? { done: 0, err: 0, usd: 0, ms: 0, json: 0, n: 0 };
      if (i.status === "done") { a.done++; a.ms += i.ms ?? 0; if (i.json_ok) a.json++; } else if (i.status === "error") a.err++;
      a.usd += i.cost_usd ?? 0; a.n++; m.set(k, a);
    }
    return [...m.entries()].map(([k, v]) => ({ model: k.split("|")[0]!, task: k.split("|")[1]!, ...v })).sort((a, b) => a.task.localeCompare(b.task) || a.model.localeCompare(b.model));
  }, [items]);
  const clips = useMemo(() => [...new Set(items.map((i) => i.clip_id))], [items]);
  const pendingCount = items.filter((i) => i.status === "pending" || i.status === "running").length;

  if (!d) return <Panel title="ИИ-анализ (fal.ai)"><p className="text-sm text-muted-foreground">Загрузка…</p></Panel>;
  const s = d.settings;
  return (
    <Panel title="ИИ-анализ (fal.ai)" description="Кадры сцены, события, оценка диалогов, описание клипов, сценарии — через модели OpenRouter на балансе fal.ai.">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Pill tone={d.configured ? "primary" : "warning"}>{d.configured ? "FAL_KEY подключён" : "нет FAL_KEY"}</Pill>
          <span>Сегодня: <b>{usd(s.spent_usd ?? 0)}</b> из {usd(s.daily_cap_usd)} · вызовов {s.calls ?? 0}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={`h-full ${(s.spent_usd ?? 0) >= s.daily_cap_usd ? "bg-destructive" : "bg-primary"}`} style={{ width: `${Math.min(100, ((s.spent_usd ?? 0) / s.daily_cap_usd) * 100)}%` }} /></div>
        {s.by_task && Object.keys(s.by_task).length > 0 && (
          <div className="flex flex-wrap gap-1.5 text-[11px]">{Object.entries(s.by_task).map(([t, v]) => <Pill key={t}>{TASK_LABEL[t] ?? t}: {v.calls} · {usd(v.usd)}</Pill>)}</div>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1"><span className="label-xs">Модель для кадров</span>
            <select value={vision} onChange={(e) => setVision(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">{d.models.map((m) => <option key={m} value={m}>{short(m)} · ${d.prices[m]?.[0]}/${d.prices[m]?.[1]}</option>)}</select></label>
          <label className="space-y-1"><span className="label-xs">Модель для текста</span>
            <select value={text} onChange={(e) => setText(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">{d.models.map((m) => <option key={m} value={m}>{short(m)}</option>)}</select></label>
          <label className="space-y-1"><span className="label-xs">Лимит в сутки, $</span>
            <Input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
        </div>
        <Button size="sm" onClick={async () => { try { await save({ data: { vision_model: vision, text_model: text, daily_cap_usd: Number(cap) } }); toast.success("Сохранено"); qc.invalidateQueries({ queryKey: ["ai-status"] }); } catch (e) { toast.error((e as Error).message); } }}><Save className="h-4 w-4" /> Сохранить</Button>
        <p className="text-[11px] text-muted-foreground">Цены — $ за 1 млн токенов (вход/выход) по OpenRouter; fal может брать немного иначе. При исчерпании лимита анализ кадров помечается «недоступно», клипы по речи продолжают резаться.</p>

        <div className="space-y-3 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium"><FlaskConical className="h-4 w-4 text-primary" /> Тест моделей на сохранённых клипах</div>
            <span className="text-xs text-muted-foreground">потрачено {usd(d.bench.spent_usd)} из ${d.bench.cap_usd}</span>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">{d.models.map((m) => (
            <label key={m} className="flex items-center gap-1.5"><input type="checkbox" checked={models.includes(m)} onChange={(e) => setModels((x) => e.target.checked ? [...x, m] : x.filter((y) => y !== m))} />{short(m)}</label>
          ))}</div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={running || !models.length || !d.configured} onClick={startBench}>{running ? `Идёт тест… осталось ${pendingCount}` : "Запустить тест (≤ $5)"}</Button>
            {running && <Button size="sm" variant="ghost" onClick={() => { stop.current = true; }}>Остановить</Button>}
          </div>
          <p className="text-[11px] text-muted-foreground">Каждый клип: 8 кадров + речь. Задачи: «описание клипа» (как в продакшене) и «вердикт» — кто кого убил, вид от стримера или зрителя, таймкоды. Держите вкладку открытой до конца.</p>

          {agg.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1 pr-2">Модель</th><th className="pr-2">Задача</th><th className="pr-2">Готово</th><th className="pr-2">Ошибки</th><th className="pr-2">JSON</th><th className="pr-2">Ср. время</th><th className="pr-2">$ / вызов</th><th>Всего</th></tr></thead>
                <tbody>{agg.map((a) => (
                  <tr key={a.model + a.task} className="border-t border-border">
                    <td className="py-1 pr-2 font-mono">{short(a.model)}</td><td className="pr-2">{a.task === "verdict" ? "вердикт" : "описание"}</td>
                    <td className="pr-2">{a.done}/{a.n}</td><td className="pr-2">{a.err || "—"}</td><td className="pr-2">{a.task === "verdict" ? `${a.json}/${a.done}` : "—"}</td>
                    <td className="pr-2">{a.done ? `${(a.ms / a.done / 1000).toFixed(1)} с` : "—"}</td><td className="pr-2">{a.done ? usd(a.usd / Math.max(1, a.done + a.err)) : "—"}</td><td>{usd(a.usd)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
          {clips.length > 0 && (
            <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Ответы по клипам ({clips.length})</summary>
              <div className="mt-2 space-y-3">{clips.map((c) => (
                <div key={c} className="rounded-md border border-border p-2">
                  <div className="mb-1 font-mono text-[10px] text-muted-foreground">клип {c.slice(0, 8)}</div>
                  {items.filter((i) => i.clip_id === c && i.status !== "pending").sort((a, b) => a.task.localeCompare(b.task) || a.model.localeCompare(b.model)).map((i) => (
                    <div key={i.id} className="border-t border-border py-1.5">
                      <b className="font-mono">{short(i.model)}</b> · {i.task === "verdict" ? "вердикт" : "описание"} {i.cost_usd != null && <span className="text-muted-foreground">· {usd(i.cost_usd)}</span>}
                      {i.error ? <p className="text-destructive">{i.error}</p> : <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-sans text-[11px] text-muted-foreground">{typeof i.output === "string" ? i.output : JSON.stringify(i.output, null, 1)}</pre>}
                    </div>))}
                </div>))}</div>
            </details>
          )}
        </div>
      </div>
    </Panel>
  );
}
