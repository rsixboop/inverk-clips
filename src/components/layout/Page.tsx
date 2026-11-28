import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Shared page building blocks: one header per page, consistent panels, empty states and status pills. */

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode | undefined; actions?: ReactNode | undefined }) {
  return (
    <header className="mb-4 flex flex-wrap items-end justify-between gap-3 md:mb-6">
      <div className="min-w-0">
        <h1 className="text-lg font-bold md:text-xl">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, description, actions, children, className, bodyClassName }: {
  title?: ReactNode | undefined; description?: ReactNode | undefined; actions?: ReactNode | undefined; children: ReactNode; className?: string | undefined; bodyClassName?: string | undefined;
}) {
  return (
    <section className={cn("panel overflow-hidden", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

export function EmptyState({ icon: Icon, title, children, action }: { icon?: LucideIcon | undefined; title: string; children?: ReactNode | undefined; action?: ReactNode | undefined }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-10 text-center">
      {Icon && <Icon className="h-7 w-7 text-muted-foreground" />}
      <p className="text-sm font-medium">{title}</p>
      {children && <div className="max-w-md text-xs text-muted-foreground">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export type Tone = "primary" | "info" | "warning" | "destructive" | "muted";
const TONE: Record<Tone, string> = {
  primary: "bg-primary/15 text-primary",
  info: "bg-info/15 text-info",
  warning: "bg-warning/15 text-warning",
  destructive: "bg-destructive/15 text-destructive",
  muted: "bg-muted text-muted-foreground",
};
const DOT: Record<Tone, string> = { primary: "bg-primary", info: "bg-info", warning: "bg-warning", destructive: "bg-destructive", muted: "bg-muted-foreground" };

export function Pill({ tone = "muted", pulse, children, className }: { tone?: Tone | undefined; pulse?: boolean | undefined; children: ReactNode; className?: string | undefined }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium", TONE[tone], className)}>
      {pulse && <span className={cn("pulse-dot h-1.5 w-1.5 rounded-full", DOT[tone])} />}
      {children}
    </span>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode | undefined; tone?: Tone | undefined }) {
  return (
    <div className="panel p-3 md:p-4">
      <div className="label-xs">{label}</div>
      <div className={cn("mt-1 font-display text-2xl font-bold", tone === "warning" && "text-warning", tone === "destructive" && "text-destructive", tone === "primary" && "text-primary")}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** Segmented tab switcher used inside pages (local state, no routing). */
export function Segmented<T extends string>({ value, onChange, items, className }: {
  value: T; onChange: (v: T) => void; items: readonly { key: T; label: ReactNode }[]; className?: string | undefined;
}) {
  return (
    <div role="tablist" className={cn("inline-flex max-w-full gap-0.5 overflow-x-auto rounded-md border border-border bg-muted p-0.5", className)}>
      {items.map((i) => (
        <button key={i.key} type="button" role="tab" aria-selected={value === i.key} onClick={() => onChange(i.key)}
          className={cn("whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors",
            value === i.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {i.label}
        </button>
      ))}
    </div>
  );
}

export const fmtTime = (s?: string | null) => (s ? new Date(s).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "—");
export const fmtDateTime = (s?: string | null) => (s ? new Date(s).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export function fmtAgo(s?: string | null) {
  if (!s) return "—";
  const sec = Math.round((Date.now() - Date.parse(s)) / 1000);
  if (sec < 60) return "только что";
  if (sec < 3600) return `${Math.round(sec / 60)} мин назад`;
  if (sec < 86400) return `${Math.round(sec / 3600)} ч назад`;
  return fmtDateTime(s);
}
