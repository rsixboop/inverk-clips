import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ThumbsUp, ThumbsDown, Volume2, VolumeX, Mic, MessageSquare, Eye, RefreshCw, Wand2, Play } from "lucide-react";
import { AppShell } from "@/components/studio/AppShell";
import { Segmented, fmtAgo } from "@/components/layout/Page";
import { feedList, rateClip, type FeedItem } from "@/lib/feed.functions";
import { getOutputUrl } from "@/lib/jobs.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/feed")({
  head: () => ({ meta: [
    { title: "Лента — Inverk Clips" }, { name: "description", content: "Лента нарезанных клипов с оценками 👍/👎." },
    { property: "og:title", content: "Лента — Inverk Clips" }, { property: "og:description", content: "Быстрый просмотр и оценка клипов." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AppShell>{() => <Feed />}</AppShell>,
});

type Filter = "unrated" | "liked" | "disliked" | "all";

function Feed() {
  const list = useServerFn(feedList); const rate = useServerFn(rateClip); const sign = useServerFn(getOutputUrl);
  const [filter, setFilter] = useState<Filter>("unrated");
  const q = useQuery({ queryKey: ["feed", filter], refetchInterval: 60_000, queryFn: () => list({ data: { filter, days: 14 } }) });
  // The visible list is a snapshot: new clips arriving every minute never shift the video being watched.
  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [ratings, setRatings] = useState<Record<string, 1 | -1 | null>>({});
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(true);
  const urls = useRef(new Map<string, Promise<string>>());
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { setItems(null); setActive(0); }, [filter]);
  useEffect(() => { if (q.data && items === null) { setItems(q.data.items); box.current?.scrollTo({ top: 0 }); } }, [q.data, items]);
  const fresh = useMemo(() => { const seen = new Set((items ?? []).map((i) => i.id)); return (q.data?.items ?? []).filter((i) => !seen.has(i.id)).length; }, [q.data, items]);

  const urlOf = useCallback((id: string) => {
    let p = urls.current.get(id);
    if (!p) { p = sign({ data: { jobId: id, download: false } }).then((r) => r.url); p.catch(() => urls.current.delete(id)); urls.current.set(id, p); }
    return p;
  }, [sign]);

  const go = useCallback((i: number) => {
    const el = box.current; if (!el || !items) return;
    const n = Math.max(0, Math.min(items.length - 1, i));
    el.scrollTo({ top: n * el.clientHeight, behavior: "smooth" });
  }, [items]);

  const doRate = useCallback(async (it: FeedItem, v: 1 | -1) => {
    const cur = ratings[it.id] !== undefined ? ratings[it.id] : it.rating;
    const next = cur === v ? 0 : v;
    setRatings((r) => ({ ...r, [it.id]: next === 0 ? null : next }));
    try { await rate({ data: { jobId: it.id, v: next } }); }
    catch (e) { setRatings((r) => ({ ...r, [it.id]: cur })); toast.error((e as Error).message); return; }
    if (next !== 0) setTimeout(() => go(active + 1), 280);
  }, [ratings, rate, go, active]);

  // Track the clip in view.
  useEffect(() => {
    const el = box.current; if (!el) return;
    const on = () => setActive(Math.round(el.scrollTop / Math.max(1, el.clientHeight)));
    el.addEventListener("scroll", on, { passive: true }); return () => el.removeEventListener("scroll", on);
  }, [items]);

  // Desktop: ↑/↓ (or K/J) to move, L = 👍, D = 👎, M = sound.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!items?.length || (e.target as HTMLElement)?.closest("input,textarea")) return;
      const it = items[active];
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); go(active + 1); }
      else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); go(active - 1); }
      else if ((e.key === "l" || e.key === "д") && it) doRate(it, 1);
      else if ((e.key === "d" || e.key === "в") && it) doRate(it, -1);
      else if (e.key === "m" || e.key === "ь") setMuted((m) => !m);
    };
    window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on);
  }, [items, active, go, doRate]);

  const c = q.data?.counts;
  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Segmented<Filter> value={filter} onChange={setFilter} items={[
          { key: "unrated", label: `Новые${c ? ` ${c.unrated}` : ""}` },
          { key: "liked", label: `👍${c ? ` ${c.liked}` : ""}` },
          { key: "disliked", label: `👎${c ? ` ${c.disliked}` : ""}` },
          { key: "all", label: "Все" },
        ]} />
        <button onClick={() => setMuted((m) => !m)} className="rounded-md p-2 text-muted-foreground hover:bg-accent" title="Звук (M)">
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
      </div>
      <div className="relative">
        {fresh > 0 && (
          <button onClick={() => { setItems(null); void q.refetch(); }}
            className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg">
            <RefreshCw className="h-3.5 w-3.5" /> Новых клипов: {fresh}
          </button>
        )}
        <div ref={box} className="h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] snap-y snap-mandatory overflow-y-scroll overscroll-contain rounded-xl bg-black md:h-[calc(100dvh-8rem)] [scrollbar-width:none]">
          {items === null ? <Center>Загрузка…</Center>
            : !items.length ? <Center>{filter === "unrated" ? "Все клипы оценены. Новые появятся здесь сами." : "Пока пусто."}</Center>
            : items.map((it, i) => (
              <FeedCard key={it.id} item={it} rating={ratings[it.id] !== undefined ? ratings[it.id]! : it.rating}
                active={i === active} near={Math.abs(i - active) <= 1} muted={muted} setMuted={setMuted}
                urlOf={urlOf} onRate={(v) => doRate(it, v)} />
            ))}
        </div>
      </div>
      <p className="hidden text-center text-[11px] text-muted-foreground md:block">↑/↓ — листать · L — 👍 · D — 👎 · M — звук</p>
    </div>
  );
}

function Center({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center p-8 text-center text-sm text-white/60">{children}</div>;
}

function FeedCard({ item, rating, active, near, muted, setMuted, urlOf, onRate }: {
  item: FeedItem; rating: 1 | -1 | null; active: boolean; near: boolean; muted: boolean; setMuted: (m: boolean) => void;
  urlOf: (id: string) => Promise<string>; onRate: (v: 1 | -1) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (near && !url) urlOf(item.id).then(setUrl).catch(() => undefined); }, [near, url, urlOf, item.id]);
  useEffect(() => {
    const el = v.current; if (!el) return;
    if (!active) { el.pause(); return; }
    el.muted = muted;
    el.play().then(() => setPaused(false)).catch(() => {
      // Browsers refuse autoplay with sound until the page was touched: fall back to muted.
      if (!el.muted) { el.muted = true; setMuted(true); el.play().catch(() => setPaused(true)); } else setPaused(true);
    });
  }, [active, url, muted, setMuted]);

  const toggle = () => { const el = v.current; if (!el) return; if (el.paused) { el.play().catch(() => undefined); setPaused(false); } else { el.pause(); setPaused(true); } };
  return (
    <section className="relative h-full w-full snap-start snap-always overflow-hidden">
      {url ? <video ref={v} src={url} loop playsInline preload={active ? "auto" : "metadata"} onClick={toggle} className="h-full w-full object-contain" />
        : <Center>Загрузка видео…</Center>}
      {paused && url && <button onClick={toggle} className="absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/50 text-white"><Play className="h-7 w-7 translate-x-0.5" /></button>}
      <div className="absolute bottom-24 right-2 flex flex-col items-center gap-4">
        <RateBtn on={rating === 1} onClick={() => onRate(1)} title="Нравится (L)" tone="like"><ThumbsUp className="h-6 w-6" /></RateBtn>
        <RateBtn on={rating === -1} onClick={() => onRate(-1)} title="Не нравится (D)" tone="dislike"><ThumbsDown className="h-6 w-6" /></RateBtn>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-3 pr-16 pt-10 text-white">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-semibold">{item.channel ?? "Эфир"}</span>
          {item.category && <span className="rounded bg-white/15 px-1.5 py-0.5">{item.category}</span>}
          {item.trigger && <span className="flex items-center gap-1 rounded bg-white/15 px-1.5 py-0.5">{item.trigger === "speech" ? <><Mic className="h-3 w-3" />речь</> : item.trigger === "vision" ? <><Eye className="h-3 w-3" />событие</> : <><MessageSquare className="h-3 w-3" />чат{item.chatters ? ` ${item.chatters}` : ""}</>}</span>}
          {item.packed && <span className="flex items-center gap-1 rounded bg-primary/80 px-1.5 py-0.5 text-primary-foreground"><Wand2 className="h-3 w-3" />упакован</span>}
          <span className="text-white/60">{fmtAgo(item.at)}</span>
        </div>
        {item.reason && <p className="mt-1 line-clamp-3 text-[13px] leading-snug text-white/90">{item.reason}</p>}
      </div>
    </section>
  );
}

function RateBtn({ on, onClick, title, tone, children }: { on: boolean; onClick: () => void; title: string; tone: "like" | "dislike"; children: ReactNode }) {
  return (
    <button onClick={onClick} title={title}
      className={cn("flex h-12 w-12 items-center justify-center rounded-full backdrop-blur transition-transform active:scale-90",
        on ? (tone === "like" ? "bg-primary text-primary-foreground" : "bg-destructive text-destructive-foreground") : "bg-black/45 text-white")}>
      {children}
    </button>
  );
}
