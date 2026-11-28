import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Bot, Play, Save } from "lucide-react";
import { autopostGet, autopostSave, autopostRun } from "@/lib/ai.functions";
import { Panel, Pill, Segmented, fmtAgo } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type Rule = { enabled: boolean; monitors: string[]; times: string[]; mode: "schedule" | "draft"; hashtags: string };
type Row = { row_key: string; data: any };
const DEF: Rule = { enabled: false, monitors: [], times: ["13:00", "18:00", "21:30"], mode: "schedule", hashtags: "" };
const oslo = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Oslo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function AutopostPanel({ channels }: { channels: Row[] }) {
  const get = useServerFn(autopostGet); const save = useServerFn(autopostSave); const run = useServerFn(autopostRun); const qc = useQueryClient();
  const q = useQuery({ queryKey: ["autopost"], queryFn: () => get(), refetchInterval: 30000 });
  const d = q.data;
  const [enabled, setEnabled] = useState(false); const [maxPacks, setMaxPacks] = useState(12);
  const [rules, setRules] = useState<Record<string, Rule>>({}); const [timesText, setTimesText] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!d || dirty) return;
    setEnabled(d.settings.enabled); setMaxPacks(d.settings.max_auto_packs_per_day);
    const r: Record<string, Rule> = {}; const t: Record<string, string> = {};
    for (const c of channels) { r[c.row_key] = { ...DEF, ...(d.settings.accounts[c.row_key] ?? {}) }; t[c.row_key] = r[c.row_key]!.times.join(", "); }
    setRules(r); setTimesText(t);
  }, [d, channels, dirty]);

  const upd = (k: string, p: Partial<Rule>) => { setRules((x) => ({ ...x, [k]: { ...(x[k] ?? DEF), ...p } })); setDirty(true); };
  async function onSave() {
    const accounts: Record<string, Rule> = {};
    for (const [k, r] of Object.entries(rules)) {
      const times = (timesText[k] ?? "").split(/[,\s]+/).filter(Boolean);
      if (times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) { toast.error("Время в формате ЧЧ:ММ через запятую"); return; }
      accounts[k] = { ...r, times };
    }
    setBusy(true);
    try { await save({ data: { enabled, max_auto_packs_per_day: maxPacks, accounts } }); setDirty(false); toast.success("Автопостинг сохранён"); qc.invalidateQueries({ queryKey: ["autopost"] }); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  async function onRun() {
    setBusy(true);
    try { const r = await run(); toast.message(r.note); qc.invalidateQueries({ queryKey: ["autopost"] }); qc.invalidateQueries({ queryKey: ["vps-cmds"] }); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }

  if (!d) return <Panel title="Автопостинг"><p className="text-sm text-muted-foreground">Загрузка…</p></Panel>;
  const name = (k: string) => channels.find((c) => c.row_key === k)?.data?.name ?? k.slice(0, 6);
  const upcoming = d.ledger.filter((l) => l.due_at && Date.parse(l.due_at) > Date.now()).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!));
  const recent = d.ledger.filter((l) => !l.due_at || Date.parse(l.due_at) <= Date.now()).slice(0, 20);

  return (
    <Panel title={<span className="flex items-center gap-2"><Bot className="h-4 w-4 text-primary" /> Автопостинг</span>}
      description="Каждый аккаунт берёт упакованные клипы своих стримеров и публикует их в свои слоты (время Осло). Один клип — только на один аккаунт."
      actions={<label className="flex items-center gap-2 text-sm">{enabled ? "включён" : "выключен"}<Switch checked={enabled} onCheckedChange={(v) => { setEnabled(v); setDirty(true); }} /></label>}>
      <div className="space-y-4">
        {d.settings.last_run && <p className="text-xs text-muted-foreground">Последний прогон {fmtAgo(d.settings.last_run)}: {(d.settings as { last_note?: string }).last_note ?? "—"}</p>}
        {!channels.length && <p className="text-sm text-muted-foreground">Сначала подключите TikTok-аккаунты в Buffer (блок «Аккаунты TikTok» выше).</p>}

        <div className="grid gap-3 lg:grid-cols-2">
          {channels.map((c) => {
            const r = rules[c.row_key] ?? DEF;
            return (
              <div key={c.row_key} className={cn("space-y-3 rounded-lg border p-3", r.enabled ? "border-primary/50" : "border-border")}>
                <div className="flex items-center justify-between gap-2">
                  <b className="truncate text-sm">@{c.data.name}</b>
                  <label className="flex items-center gap-2 text-xs">{r.enabled ? "постит" : "не постит"}<Switch checked={r.enabled} onCheckedChange={(v) => upd(c.row_key, { enabled: v })} /></label>
                </div>
                <div className="space-y-1">
                  <div className="label-xs">Стримеры этого аккаунта</div>
                  <div className="flex flex-wrap gap-1.5">{d.monitors.map((m) => {
                    const on = r.monitors.includes(m.id);
                    return <button key={m.id} type="button" onClick={() => upd(c.row_key, { monitors: on ? r.monitors.filter((x) => x !== m.id) : [...r.monitors, m.id] })}
                      className={cn("rounded-full border px-2.5 py-1 text-xs", on ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>{m.channel_title || m.input}</button>;
                  })}</div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="space-y-1"><span className="label-xs">Время постов</span>
                    <Input value={timesText[c.row_key] ?? ""} onChange={(e) => { setTimesText((x) => ({ ...x, [c.row_key]: e.target.value })); setDirty(true); }} placeholder="13:00, 18:00, 21:30" /></label>
                  <div className="space-y-1"><span className="label-xs">Как публиковать</span>
                    <Segmented value={r.mode} onChange={(v) => upd(c.row_key, { mode: v })} items={[{ key: "schedule", label: "Сам по расписанию" }, { key: "draft", label: "Черновик в Buffer" }]} /></div>
                </div>
                <label className="block space-y-1"><span className="label-xs">Постоянные хэштеги</span>
                  <Input value={r.hashtags} onChange={(e) => upd(c.row_key, { hashtags: e.target.value })} placeholder="#стрим #dota2" /></label>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={onSave} disabled={busy || !dirty}><Save className="h-4 w-4" /> Сохранить</Button>
          <Button size="sm" variant="secondary" onClick={onRun} disabled={busy || dirty || !d.settings.enabled}><Play className="h-4 w-4" /> Запустить сейчас</Button>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">авто-упаковка в сутки, макс.
            <Input className="h-8 w-16" inputMode="numeric" value={maxPacks} onChange={(e) => { setMaxPacks(Math.max(0, Math.min(60, Number(e.target.value) || 0))); setDirty(true); }} /></label>
        </div>
        <p className="text-[11px] text-muted-foreground">Работает сам каждые 10 минут, даже когда приложение закрыто. Если упакованных клипов не хватает на ближайшие слоты, конвейер сам упакует лучшие свежие клипы этих стримеров. Подпись пишет ИИ: крючок, «🎮 стример» и хэштеги.</p>

        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-1.5"><div className="label-xs">Запланировано ({upcoming.length})</div>
            {!upcoming.length && <p className="text-xs text-muted-foreground">Пока ничего.</p>}
            {upcoming.map((l) => <LedgerItem key={l.job_id} l={l} account={name(l.account)} />)}</div>
          <div className="space-y-1.5"><div className="label-xs">Недавно</div>
            {!recent.length && <p className="text-xs text-muted-foreground">Пока ничего.</p>}
            {recent.map((l) => <LedgerItem key={l.job_id} l={l} account={name(l.account)} />)}</div>
        </div>
        {d.monitors.length > 0 && Object.values(rules).some((r) => r.enabled && !r.monitors.length) && <p className="text-xs text-warning">У включённого аккаунта не выбраны стримеры — он ничего не опубликует.</p>}
      </div>
    </Panel>
  );
}

function LedgerItem({ l, account }: { l: any; account: string }) {
  const c = l.command as { status?: string; result?: any; error?: string } | null;
  const st = l.state === "submitting" ? { t: "отправка…", tone: "info" as const }
    : !c ? { t: "в очереди", tone: "muted" as const }
    : c.status === "done" ? { t: l.mode === "draft" ? "черновик в Buffer" : "в расписании Buffer", tone: "primary" as const }
    : c.status === "failed" ? { t: "ошибка", tone: "destructive" as const } : { t: "ждёт VPS", tone: "info" as const };
  return (
    <div className="rounded-md border border-border p-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5"><b>@{account}</b>{l.due_at && <span className="text-muted-foreground">{oslo(l.due_at)}</span>}<Pill tone={st.tone}>{st.t}</Pill></div>
      {l.caption && <p className="mt-1 line-clamp-2 text-muted-foreground">{l.caption}</p>}
      {c?.error && <p className="mt-1 text-destructive">{c.error}</p>}
    </div>
  );
}
