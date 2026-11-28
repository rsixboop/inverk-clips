import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Download, Copy, Play, Radio, FolderOpen, Clapperboard, MessageSquare, Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOutputUrl } from "@/lib/jobs.functions";
import { Pill, fmtAgo } from "@/components/layout/Page";
import type { Clip } from "./useClips";

const SRC = {
  live: { label: "Эфир", icon: Radio },
  folder: { label: "Папка", icon: FolderOpen },
  render: { label: "Ролик", icon: Clapperboard },
} as const;

/** One ready MP4. The video is signed and loaded only when the user presses play, so a long grid stays cheap. */
export function ClipCard({ clip }: { clip: Clip }) {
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
          <Pill tone={clip.source === "render" ? "info" : "primary"}><S.icon className="h-3 w-3" />{S.label}</Pill>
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
        <div className="mt-auto flex gap-1.5">
          <Button size="sm" className="flex-1" onClick={download}><Download className="h-4 w-4" /> MP4</Button>
          {j.caption && <Button size="sm" variant="secondary" title="Скопировать подпись" onClick={() => { navigator.clipboard.writeText(j.caption ?? ""); toast.success("Подпись скопирована"); }}><Copy className="h-4 w-4" /></Button>}
        </div>
      </div>
    </article>
  );
}
