import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { LayoutDashboard, BarChart3, CalendarDays, Film, Flame, Palette, Radio, Clapperboard, Newspaper, Send, Settings, LogOut, MoreHorizontal, type LucideIcon } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { useJobs } from "@/hooks/use-jobs";
import { VpsBadge } from "@/components/vps/VpsBadge";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { STATUS } from "@/lib/job-meta";
import { Pill } from "@/components/layout/Page";
import { cn } from "@/lib/utils";

type To = "/" | "/analytics" | "/calendar" | "/feed" | "/library" | "/sources" | "/queue" | "/news" | "/control" | "/style" | "/settings";
type NavItem = { to: To; label: string; icon: LucideIcon; hint: string };
/** Grouped by what the owner does: watch the pipeline, then publish, then configure. */
const GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Работа", items: [
    { to: "/", label: "Обзор", icon: LayoutDashboard, hint: "Что происходит сейчас" },
    { to: "/analytics", label: "Аналитика", icon: BarChart3, hint: "Воронка, просмотры, стримеры, затраты" },
    { to: "/calendar", label: "Календарь", icon: CalendarDays, hint: "Что и когда выходит в TikTok и YouTube" },
    { to: "/feed", label: "Лента", icon: Flame, hint: "Листать клипы и ставить 👍/👎" },
    { to: "/library", label: "Клипы", icon: Film, hint: "Все готовые MP4" },
    { to: "/sources", label: "Эфиры", icon: Radio, hint: "Каналы, моменты, записи" },
    { to: "/queue", label: "Ролики", icon: Clapperboard, hint: "Создание и задачи рендера" },
    { to: "/news", label: "GTA VI News", icon: Newspaper, hint: "Новостные ролики" },
  ] },
  { title: "Публикация", items: [
    { to: "/control", label: "TikTok, YouTube и VPS", icon: Send, hint: "Buffer, YouTube, VPS, архив" },
  ] },
  { title: "Система", items: [
    { to: "/style", label: "Оформление", icon: Palette, hint: "Заголовок, плашка, субтитры роликов" },
    { to: "/settings", label: "Настройки", icon: Settings, hint: "Сервисы, рекордер, токены" },
  ] },
];
const ALL = GROUPS.flatMap((g) => g.items);
/** Mobile bottom bar: the four daily destinations; the rest live under "Ещё". */
const MOBILE: To[] = ["/", "/feed", "/library", "/sources"];

function isActive(path: string, to: string) { return to === "/" ? path === "/" : path === to || path.startsWith(to + "/"); }

export function AppShell({ children }: { children: (userId: string) => ReactNode }) {
  const { user, loading } = useAuth();
  const nav = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [more, setMore] = useState(false);
  useEffect(() => { if (!loading && !user) nav({ to: "/auth" }); }, [loading, user, nav]);
  useEffect(() => { setMore(false); }, [path]);
  useJobs(!!user, true); // keeps the pipeline ticking on every page while jobs are active
  if (loading || !user) return <div className="flex min-h-screen items-center justify-center text-muted-foreground">Загрузка…</div>;
  const mobileMoreActive = !MOBILE.some((to) => isActive(path, to));

  return (
    <div className="min-h-screen bg-background md:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-3 py-5 md:flex">
        <Link to="/" className="mb-6 px-2 font-display text-sm font-bold text-sidebar-foreground">INVERK<span className="text-primary">·</span>CLIPS</Link>
        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <div className="label-xs mb-1.5 px-2.5">{g.title}</div>
              <div className="flex flex-col gap-0.5">
                {g.items.map((n) => <NavLink key={n.to} item={n} active={isActive(path, n.to)} />)}
              </div>
            </div>
          ))}
        </nav>
        <ActiveJobs />
        <div className="mt-3 space-y-1 border-t border-sidebar-border pt-3">
          <VpsBadge />
          <button onClick={() => supabase.auth.signOut()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" title="Выйти">
            <LogOut className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{user.email}</span>
          </button>
        </div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-sidebar-border bg-sidebar/95 px-4 py-2.5 backdrop-blur md:hidden">
        <Link to="/" className="font-display text-sm font-bold">INVERK<span className="text-primary">·</span>CLIPS</Link>
        <VpsBadge />
      </header>

      <main className="min-w-0 flex-1 px-4 pb-24 pt-4 md:px-8 md:pb-10 md:pt-7">
        <div className="mx-auto w-full max-w-6xl">{children(user.id)}</div>
      </main>

      {/* Mobile bottom navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-sidebar-border bg-sidebar/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {MOBILE.map((to) => { const n = ALL.find((x) => x.to === to)!; return <BottomLink key={to} item={n} active={isActive(path, to)} />; })}
        <button onClick={() => setMore(true)} className={cn("flex flex-col items-center gap-0.5 py-2 text-[10px]", mobileMoreActive ? "text-primary" : "text-muted-foreground")}>
          <MoreHorizontal className="h-5 w-5" /> Ещё
        </button>
      </nav>
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent side="bottom" className="rounded-t-xl p-4">
          <SheetHeader><SheetTitle className="text-left text-sm">Разделы</SheetTitle></SheetHeader>
          <div className="mt-3 grid gap-1">
            {ALL.filter((n) => !MOBILE.includes(n.to)).map((n) => (
              <Link key={n.to} to={n.to} className={cn("flex items-center gap-3 rounded-md px-3 py-3 text-sm", isActive(path, n.to) ? "bg-accent text-primary" : "hover:bg-accent")}>
                <n.icon className="h-4 w-4" /><span className="flex-1">{n.label}</span><span className="text-xs text-muted-foreground">{n.hint}</span>
              </Link>
            ))}
            <button onClick={() => supabase.auth.signOut()} className="flex items-center gap-3 rounded-md px-3 py-3 text-sm text-muted-foreground hover:bg-accent">
              <LogOut className="h-4 w-4" /> Выйти · <span className="truncate">{user.email}</span>
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link to={item.to} title={item.hint}
      className={cn("flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors",
        active ? "bg-sidebar-accent font-medium text-primary" : "text-sidebar-foreground hover:bg-sidebar-accent")}>
      <item.icon className="h-4 w-4 shrink-0" /> {item.label}
    </Link>
  );
}

function BottomLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link to={item.to} className={cn("flex flex-col items-center gap-0.5 py-2 text-[10px]", active ? "text-primary" : "text-muted-foreground")}>
      <item.icon className="h-5 w-5" /> {item.label}
    </Link>
  );
}

/** Small live counter so running renders are visible from any page. */
function ActiveJobs() {
  const jobs = useJobs(true).data ?? [];
  const running = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const review = jobs.filter((j) => j.status === "review").length;
  if (!running && !review) return null;
  return (
    <Link to="/queue" className="mt-3 flex flex-wrap gap-1 rounded-md border border-sidebar-border px-2.5 py-2 text-[11px] hover:bg-sidebar-accent">
      {running > 0 && <Pill tone="info" pulse>в работе: {running}</Pill>}
      {review > 0 && <Pill tone="warning">ждут проверки: {review}</Pill>}
    </Link>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status];
  return <Pill tone={s?.tone ?? "muted"} pulse={status === "running"}>{s?.label ?? status}</Pill>;
}
