import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Plus, Save, Search, Trash2, RefreshCw } from "lucide-react";
import { categoriesGet, categoriesSave, recategorize, twitchSearchCategories } from "@/lib/ai.functions";
import { Panel } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Cat = { id?: string; name: string; aliases: string[]; hints: string; twitch: string };
type Draft = Cat & { aliasText: string };

/** Owner-defined clip categories. The app hard-codes no games: names, aliases, Twitch category and visual hints live here. */
export function CategoriesPanel() {
  const get = useServerFn(categoriesGet); const save = useServerFn(categoriesSave); const recat = useServerFn(recategorize); const search = useServerFn(twitchSearchCategories);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["categories"], queryFn: () => get() });
  const [rows, setRows] = useState<Draft[]>([]); const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Record<number, { id: string; name: string }[]>>({});
  useEffect(() => { if (q.data && !dirty) setRows(q.data.map((c) => ({ ...c, aliasText: c.aliases.join(", ") }))); }, [q.data, dirty]);
  const upd = (i: number, p: Partial<Draft>) => { setRows((r) => r.map((x, k) => (k === i ? { ...x, ...p } : x))); setDirty(true); };

  async function onSave() {
    setBusy(true);
    try {
      await save({ data: { items: rows.filter((r) => r.name.trim()).map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), aliases: r.aliasText.split(",").map((a) => a.trim()).filter(Boolean), hints: r.hints, twitch: r.twitch.trim() })) } });
      setDirty(false); toast.success("Категории сохранены"); qc.invalidateQueries({ queryKey: ["categories"] });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  async function onSearch(i: number) {
    const name = rows[i]?.twitch || rows[i]?.name; if (!name || name.length < 2) return;
    try { setFound((f) => ({ ...f, [i]: [] })); const r = await search({ data: { query: name } }); setFound((f) => ({ ...f, [i]: r })); if (!r.length) toast.message("Twitch ничего не нашёл"); }
    catch (e) { toast.error((e as Error).message); }
  }

  return (
    <Panel title="Категории клипов" description="По ним клипы раскладываются по TikTok-аккаунтам. Игра определяется по категории трансляции в Twitch, а если её нет — моделью по кадрам с вашими подсказками.">
      <div className="space-y-3">
        {rows.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className="space-y-2 rounded-lg border border-border p-3">
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <label className="space-y-1"><span className="label-xs">Название</span><Input value={r.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="GTA VI" /></label>
              <label className="space-y-1"><span className="label-xs">Категория в Twitch (точно)</span>
                <div className="flex gap-1.5"><Input value={r.twitch} onChange={(e) => upd(i, { twitch: e.target.value })} placeholder="Grand Theft Auto VI" />
                  <Button size="sm" variant="secondary" type="button" title="Найти в Twitch" onClick={() => onSearch(i)}><Search className="h-4 w-4" /></Button></div></label>
              <Button size="sm" variant="ghost" className="self-end" title="Удалить" onClick={() => { setRows((x) => x.filter((_, k) => k !== i)); setDirty(true); }}><Trash2 className="h-4 w-4" /></Button>
            </div>
            {found[i]?.length ? <div className="flex flex-wrap gap-1.5">{found[i]!.map((g) => <button key={g.id} type="button" onClick={() => { upd(i, { twitch: g.name }); setFound((f) => ({ ...f, [i]: [] })); }} className="rounded-full border border-border px-2.5 py-1 text-xs hover:border-primary">{g.name}</button>)}</div> : null}
            <label className="block space-y-1"><span className="label-xs">Другие названия (через запятую)</span><Input value={r.aliasText} onChange={(e) => upd(i, { aliasText: e.target.value })} placeholder="Grand Theft Auto VI, GTA 6" /></label>
            <label className="block space-y-1"><span className="label-xs">Подсказки для модели (как узнать по картинке)</span>
              <Textarea rows={2} value={r.hints} onChange={(e) => upd(i, { hints: e.target.value })} placeholder="Вышла в ноябре 2026; Вайс-Сити и штат Леонида; герои Лусия и Джейсон; не путать с GTA V" /></label>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => { setRows((x) => [...x, { name: "", aliases: [], aliasText: "", hints: "", twitch: "" }]); setDirty(true); }}><Plus className="h-4 w-4" /> Категория</Button>
          <Button size="sm" onClick={onSave} disabled={busy || !dirty}><Save className="h-4 w-4" /> Сохранить</Button>
          <Button size="sm" variant="ghost" disabled={busy || dirty} onClick={async () => { setBusy(true); try { const r = await recat(); toast.success(`Пересчёт запущен (${r.reset} клипов)`); qc.invalidateQueries({ queryKey: ["jobs"] }); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } }}>
            <RefreshCw className="h-4 w-4" /> Пересчитать клипы за 3 дня</Button>
        </div>
      </div>
    </Panel>
  );
}
