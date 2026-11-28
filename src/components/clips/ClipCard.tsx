import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Download, Copy, Play, Radio, FolderOpen, Clapperboard, MessageSquare, Mic, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOutputUrl } from "@/lib/jobs.functions";
import { setClipCategory } from "@/lib/ai.functions";
import { useQueryClient } from "@tanstack/react-query";
import { Pill, fmtAgo } from "@/components/layout/Page";
import type { Clip, PackInfo } from "./useClips";

const SRC = {
  live: { label: "Эфир", icon: Radio },
  folder: { label: "Папка", icon: FolderOpen },
  render: { label: "Ролик", icon: Clapperboard },
  pack: { label: "Упаковано", icon: Wand2 },
} as const;
const PACK_LABEL: Record<string, string> = { new: "в очереди", transcribe_submitting: "речь…", transcribing: "речь…", layout: "раскладка…", render: "ждёт VPS", rendering: "рендер на VPS…", verify: "проверка…", done: "упакован", failed: "ошибка" };

/** One ready MP4. The video is signed and loaded only when the user presses play, so a long grid stays cheap. */
export function ClipCard({ clip, pack, onPack, categories }: { clip: Clip; pack?: PackInfo | undefined; onPack?: ((jobId: string) => void) | undefined; categories?: { id: string; name: string }[] | undefined }) {
  const setCat = useServerFn(setClipCategory); const qc = useQueryClient();
  const sign = useServerFn(getOutputUrl);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const S = SRC[clip.source];
  const j = clip.job;

  async function play() {
    setLoading(true);
    try { setUrl((await sign({ data: { jobId: j.id, download: false } })).url); } catch (e) { toast.error((e as Error).message); }
    setLoading(false);
  }
  async function download() {
    try { window.location.href = (await sign({ data: { jobId: j.id, download: true } })).url; } catch (e) { toast.error((e as Error).message); }
  }

  return (
    <article className="panel flex flex-col overflow-hidden">
      <div className="relative aspect-[9/16] bg-sidebar">
        {url ? <video src={url} controls autoPlay playsInline className="h-full w-full object-contain" /> : (
          <button onClick={play} disabled={loading} className="group flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/15 text-primary transition-transform group-hover:scale-110">
              {loading ? <span className="pulse-dot h-2.5 w-2.5 rounded-full bg-primary" /> : <Play className="h-5 w-5 translate-x-0.5" />}
            </span>
            <span className="line-clamp-3 text-xs text-muted-foreground">{clip.reason ?? clip.title}</span>
          </button>
        )}
        <div className="pointer-events-none absolute left-2 top-2 flex gap-1">
          <Pill tone={clip.source === "render" ? "info" : clip.source === "pack" ? "warning" : "primary"}><S.icon className="h-3 w-3" />{S.label}</Pill>
          {clip.trigger && <Pill>{clip.trigger === "speech" ? <><Mic className="h-3 w-3" />речь</> : <><MessageSquare className="h-3 w-3" />чат</>}</Pill>}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium" title={clip.title}>{clip.title}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {[clip.channel, fmtAgo(clip.at), j.output_bytes ? `${(j.output_bytes / 1048576).toFixed(1)} МБ` : null, clip.chatters ? `${clip.chatters} зрит.` : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        {categories && categories.length > 0 && (clip.source === "live" || clip.source === "pack") && (
          <select aria-label="Категория" value={clip.category?.id ?? ""} title={clip.category ? `источник: ${clip.category.source}, уверенность ${Math.round((clip.category.confidence ?? 0) * 100)}%` : "ещё не определена"}
            onChange={async (e) => { try { await setCat({ data: { job_id: clip.job.id, category_id: e.target.value || null } }); qc.invalidateQueries({ queryKey: ["jobs"] }); toast.success("Категория сохранена"); } catch (err) { toast.error((err as Error).message); } }}
            className={`h-7 w-full rounded border px-1.5 text-[11px] ${clip.category?.id ? "border-primary/50 bg-primary/10 text-primary" : "border-border bg-background text-muted-foreground"}`}>
            <option value="">{clip.category ? "без категории" : "категория: определяется…"}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}{clip.category?.id === c.id && clip.category.source !== "owner" ? " · авто" : ""}</option>)}
          </select>
        )}
        {pack && <p className={`truncate text-[11px] ${pack.state === "failed" ? "text-destructive" : "text-muted-foreground"}`} title={pack.error ?? pack.note ?? ""}>Упаковка: {PACK_LABEL[pack.state] ?? pack.state}{pack.error ? ` · ${pack.error}` : pack.note ? ` · ${pack.note}` : ""}</p>}
        <div className="mt-auto flex gap-1.5">
          <Button size="sm" className="flex-1" onClick={download}><Download className="h-4 w-4" /> MP4</Button>
          {onPack && clip.source === "live" && (!pack || pack.state === "failed" || pack.state === "done") && (
            <Button size="sm" variant="secondary" title={pack?.state === "done" ? "Упаковать заново" : "Вебка сверху, игра снизу, субтитры"} onClick={() => onPack(j.id)}><Wand2 className="h-4 w-4" /></Button>
          )}
          {j.caption && <Button size="sm" variant="secondary" title="Скопировать подпись" onClick={() => { navigator.clipboard.writeText(j.caption ?? ""); toast.success("Подпись скопирована"); }}><Copy className="h-4 w-4" /></Button>}
        </div>
      </div>
    </article>
  );
}
