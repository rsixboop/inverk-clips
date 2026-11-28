import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Compass, Plus } from "lucide-react";
import { categoriesGet, twitchSuggest } from "@/lib/ai.functions";
import { addMonitor } from "@/lib/live.functions";
import { Panel, Segmented, fmtAgo } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";

/** Who is live right now in each owner category (Twitch Helix). Adding is always the owner's click; recording needs rights. */
export function TwitchSuggest() {
  const getCats = useServerFn(categoriesGet); const suggest = useServerFn(twitchSuggest); const add = useServerFn(addMonitor); const qc = useQueryClient();
  const cats = (useQuery({ queryKey: ["categories"], queryFn: () => getCats() }).data ?? []).filter((c) => c.twitch);
  const [cat, setCat] = useState(""); const [lang, setLang] = useState<"ru" | "en" | "all">("ru");
  const active = cat || cats[0]?.id || "";
  const q = useQuery({ queryKey: ["twitch-suggest", active, lang], enabled: !!active, staleTime: 120_000,
    queryFn: () => suggest({ data: { category_id: active, language: lang === "all" ? null : lang } }) });
  if (!cats.length) return null;
  return (
    <Panel title={<span className="flex items-center gap-2"><Compass className="h-4 w-4 text-primary" /> Кто сейчас в эфире по категориям</span>}
      description="Подсказки из Twitch. Новый канал добавляется в режиме «только таймкоды»; запись и нарезку включайте, только если это ваш канал или есть разрешение."
      actions={<Segmented value={lang} onChange={setLang} items={[{ key: "ru", label: "RU" }, { key: "en", label: "EN" }, { key: "all", label: "Все" }]} />}>
      <div className="space-y-3">
        <Segmented value={active} onChange={setCat} items={cats.map((c) => ({ key: c.id, label: c.name }))} />
        {q.isLoading && <p className="text-xs text-muted-foreground">Загрузка…</p>}
        {q.error && <p className="text-xs text-destructive">{(q.error as Error).message}</p>}
        {q.data && !q.data.length && <p className="text-xs text-muted-foreground">Сейчас никого (или все уже отслеживаются).</p>}
        <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
          {(q.data ?? []).slice(0, 15).map((s) => (
            <div key={s.login} className="flex items-center gap-3 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <a href={`https://www.twitch.tv/${s.login}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">{s.name}</a>
                <span className="ml-2 text-muted-foreground">{s.viewers.toLocaleString("ru-RU")} зрит. · {s.language.toUpperCase()} · в эфире {fmtAgo(s.started_at).replace(" назад", "")}</span>
                <p className="truncate text-muted-foreground">{s.title}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={async () => {
                try { await add({ data: { input: `twitch.tv/${s.login}`, media_mode: "timestamp_only", rights: false } }); toast.success(`${s.name} добавлен (таймкоды)`); qc.invalidateQueries({ queryKey: ["live-monitors"] }); qc.invalidateQueries({ queryKey: ["twitch-suggest"] }); }
                catch (e) { toast.error((e as Error).message); }
              }}><Plus className="h-3.5 w-3.5" /> Следить</Button>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}
