import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { useSources, type Source } from "@/hooks/use-jobs";
import { supabase } from "@/integrations/supabase/client";
import { PERMISSIONS } from "@/lib/job-meta";
import { LivePanel } from "@/components/studio/LivePanel";
import { FolderPanel } from "@/components/studio/FolderPanel";
import { TwitchSuggest } from "@/components/studio/TwitchSuggest";
import { PageHeader, Segmented, EmptyState, Pill } from "@/components/layout/Page";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/sources")({
  head: () => ({ meta: [
    { title: "Эфиры — Inverk Clips" }, { name: "description", content: "Каналы под наблюдением, моменты, записи и файлы-источники." },
    { property: "og:title", content: "Эфиры — Inverk Clips" }, { property: "og:description", content: "Каналы, моменты и записи." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <Sources />}</AppShell>,
});

const KIND: Record<string, string> = { upload: "Загруженный файл", direct_url: "Прямой MP4", youtube: "YouTube (нужен файл)", twitch: "Twitch (нужен файл)", stock: "Сохранённый сток", channel: "Канал", research_link: "Ссылка-источник" };

function Sources() {
  const list = useSources(true).data ?? [];
  const [tab, setTab] = useState<"live" | "folder" | "files">("live");
  const [adding, setAdding] = useState(false);
  return (
    <div>
      <PageHeader title="Эфиры" description="Каналы под наблюдением: приложение ловит всплески чата и речи, а рекордер вырезает из них клипы."
        actions={tab === "live" && !adding && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Добавить канал</Button>} />
      <Segmented className="mb-4" value={tab} onChange={setTab} items={[
        { key: "live", label: "Каналы" }, { key: "folder", label: "Папка записей" }, { key: "files", label: `Файлы · ${list.length}` },
      ]} />
      {tab === "live" && <div className="space-y-4"><LivePanel adding={adding} setAdding={setAdding} /><TwitchSuggest /></div>}
      {tab === "folder" && <FolderPanel />}
      {tab === "files" && <Files list={list} />}
    </div>
  );
}

function Files({ list }: { list: Source[] }) {
  const qc = useQueryClient();
  async function setPerm(id: string, permission: string) {
    const { error } = await supabase.from("sources").update({ permission }).eq("id", id);
    if (error) toast.error(error.message); else qc.invalidateQueries({ queryKey: ["sources"] });
  }
  if (!list.length) return <EmptyState title="Файлов нет">Футаж для роликов добавляется в форме «Новый ролик» в разделе «Ролики».</EmptyState>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">Используйте только своё видео или материалы с лицензией/разрешением. Источник без указанных прав блокирует рендер.</p>
      <div className="panel divide-y divide-border overflow-hidden">
        {list.map((s) => (
          <div key={s.id} className="grid items-center gap-3 px-4 py-3 text-sm md:grid-cols-[1fr_180px]">
            <div className="flex min-w-0 gap-3">
              {s.preview_url && <img src={s.preview_url} alt="" className="h-12 w-8 shrink-0 rounded object-cover" />}
              <div className="min-w-0">
                <div className="truncate">{s.title || s.url}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Pill>{KIND[s.kind] ?? s.kind}</Pill>
                  {s.duration_s ? <span>{Number(s.duration_s).toFixed(1)} с</span> : null}
                  {s.bytes ? <span>{(s.bytes / 1048576).toFixed(1)} МБ</span> : null}
                  {(s.license || s.attribution) && <span>{s.license}{s.attribution ? ` · ${s.attribution}` : ""}</span>}
                </div>
                {s.status_note && <div className="mt-0.5 text-xs text-warning">{s.status_note}</div>}
              </div>
            </div>
            <select aria-label="Права" value={s.permission} onChange={(e) => setPerm(s.id, e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-xs">
              {PERMISSIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}
