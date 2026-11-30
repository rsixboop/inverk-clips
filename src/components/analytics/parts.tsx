import { useMemo, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";

export const nf = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
export const usd = (n: number | null | undefined) => (n == null ? "—" : `$${n.toFixed(n < 10 ? 2 : 1)}`);
export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");

/** Stat tile: label, big proportional figure, optional delta vs the previous period. */
export function Tile({ label, value, sub, delta }: { label: string; value: ReactNode; sub?: ReactNode; delta?: { now: number; prev: number } | undefined }) {
  // Too little data in the previous period makes a percentage meaningless (+1858%), so no arrow below 5.
  const d = delta && delta.prev >= 5 ? Math.round(((delta.now - delta.prev) / delta.prev) * 100) : null;
  return (
    <div className="panel flex min-w-0 flex-col gap-1 p-3.5">
      <div className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-2xl font-semibold leading-none">{value}</div>
      <div className="flex min-h-4 items-center gap-1.5 text-[11px] text-muted-foreground">
        {d != null && d !== 0 && (
          <span className={cn("inline-flex items-center gap-0.5 font-medium", d > 0 ? "text-success" : "text-destructive")}>
            {d > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}{Math.abs(d)}%
          </span>
        )}
        {d != null && <span>к прошлому периоду</span>}
        {sub && <span className="truncate">{sub}</span>}
      </div>
    </div>
  );
}

/** Ranked horizontal bars on one baseline (one hue); the figure sits outside the bar so it never clips. */
export function BarList({ rows, tone = "primary", fmt = (v: number) => nf(v), extra }: {
  rows: { key: string; label: ReactNode; value: number; hint?: string; tone?: "primary" | "warning" | "muted" }[];
  tone?: "primary" | "warning" | "muted"; fmt?: (v: number) => string; extra?: (key: string) => ReactNode;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const fill = { primary: "bg-primary", warning: "bg-warning", muted: "bg-muted-foreground/60" } as const;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.key} title={r.hint} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-xs sm:grid-cols-[minmax(0,12rem)_1fr_auto]">
          <span className="truncate text-foreground/90">{r.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-muted">
            <span className={cn("block h-full rounded-full", fill[r.tone ?? tone])} style={{ width: `${Math.max(r.value > 0 ? 2 : 0, (r.value / max) * 100)}%` }} />
          </span>
          <span className="min-w-12 text-right tabular-nums text-foreground">{fmt(r.value)}{extra?.(r.key)}</span>
        </li>
      ))}
    </ul>
  );
}

const AXIS = { fontSize: 10, fill: "var(--muted-foreground)" };
/** One small single-series column chart (small multiples share the x buckets). */
export function MiniColumns({ title, data, field, fmt = (v: number) => nf(v), color = "var(--primary)", total }: {
  title: string; data: Record<string, number | string | null>[]; field: string; fmt?: (v: number) => string; color?: string; total?: ReactNode;
}) {
  return (
    <div className="panel p-3.5">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold">{title}</h3>
        {total != null && <span className="text-xs text-muted-foreground">{total}</span>}
      </div>
      <div className="h-36">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: -18 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeWidth={0.6} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: "var(--border)" }} interval="preserveStartEnd" minTickGap={14} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} allowDecimals={false} tickFormatter={(v: number) => fmt(v)} />
            <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
              labelStyle={{ color: "var(--muted-foreground)" }} itemStyle={{ color: "var(--foreground)" }} formatter={(v: number) => [fmt(v), title]} />
            <Bar dataKey={field} fill={color} radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export type Col<T> = { key: string; label: ReactNode; value: (r: T) => number | string | null; render?: (r: T) => ReactNode; align?: "left" | "right"; title?: string };
/** Sortable table (click a header). The accessible view of every chart on the page. */
export function SortTable<T>({ rows, cols, initial, rowKey, empty = "Нет данных за период", dim }: { rows: T[]; cols: Col<T>[]; initial: string; rowKey: (r: T) => string; empty?: string; dim?: (r: T) => boolean }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: initial, dir: -1 });
  const sorted = useMemo(() => {
    const c = cols.find((x) => x.key === sort.key); if (!c) return rows;
    return [...rows].sort((a, b) => {
      const va = c.value(a), vb = c.value(b);
      if (va == null && vb == null) return 0; if (va == null) return 1; if (vb == null) return -1;
      return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "ru")) * sort.dir;
    });
  }, [rows, cols, sort]);
  if (!rows.length) return <p className="py-6 text-center text-xs text-muted-foreground">{empty}</p>;
  return (
    <div className="-mx-4 overflow-x-auto px-4">
      <table className="w-full min-w-[640px] border-collapse text-xs">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            {cols.map((c) => (
              <th key={c.key} title={c.title} className={cn("whitespace-nowrap px-2 py-2 font-medium first:pl-0", c.align === "left" ? "text-left" : "text-right")}>
                <button type="button" onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : -1 }))}
                  className={cn("inline-flex items-center gap-1 hover:text-foreground", sort.key === c.key && "text-foreground")}>
                  {c.label}{sort.key === c.key ? (sort.dir === -1 ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />) : <ChevronsUpDown className="h-3 w-3 opacity-40" />}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={rowKey(r)} className={cn("border-b border-border/60 last:border-0 hover:bg-muted/40", dim?.(r) && "opacity-50")}>
              {cols.map((c) => (
                <td key={c.key} className={cn("whitespace-nowrap px-2 py-2 tabular-nums first:pl-0", c.align === "left" ? "text-left" : "text-right")}>
                  {c.render ? c.render(r) : (() => { const v = c.value(r); return typeof v === "number" ? nf(v) : v ?? "—"; })()}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Section anchor with a heading; the sticky nav links to these ids. */
export function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-28 space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}
