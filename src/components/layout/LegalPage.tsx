import type { ReactNode } from "react";

/** Public legal pages required by Google's OAuth consent screen (no login). */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-5 py-10 text-sm leading-relaxed text-foreground">
      <a href="/" className="font-display text-base font-bold">INVERK·CLIPS</a>
      <h1 className="mt-6 text-xl font-bold">{title}</h1>
      <p className="mt-1 text-xs text-muted-foreground">Last updated: {updated} · Contact: reach@inverk.tech</p>
      <div className="mt-6 space-y-4 [&_h2]:mt-6 [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc">{children}</div>
    </main>
  );
}
