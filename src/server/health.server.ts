// Owner health report for Phil (Telegram): current problems with stable ids (Phil dedups one message per issue per
// day through its durable outbox) and a morning digest of yesterday. Read-only, a handful of cheap queries.
import { failedServices, type ServiceInfo } from "@/lib/vps-ops";
import { localYmd, tzOffsetMinutes } from "@/lib/autopost";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export type HealthAlert = { id: string; severity: "critical" | "warning"; text: string };
export type HealthReport = { at: string; alerts: HealthAlert[]; digest: { date: string; text: string } | null };

const LOST_RE = /Нет записи до|удалено из буфера|разрыв|Обрывок|ffmpeg|Command '/i;
const H = 3600_000;

export async function healthReport(uid: string, now = new Date()): Promise<HealthReport> {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const alerts: HealthAlert[] = [];
  const since24 = new Date(now.getTime() - 24 * H).toISOString();
  const [agentQ, monQ, hlQ, apQ, aiQ, mirrorQ, ledgerQ, packQ] = await Promise.all([
    db.from("vps_agents").select("id,last_seen_at,services,agent_version").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("live_monitors").select("id,channel_title,input,media_mode,observation,recorder_state,enabled,archived_at").eq("user_id", uid).eq("enabled", true).is("archived_at", null),
    db.from("live_highlights").select("status,detail,monitor_id").eq("user_id", uid).gte("created_at", since24).limit(3000),
    db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "autopost").maybeSingle(),
    db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "ai").maybeSingle(),
    db.from("vps_mirror").select("kind,row_key,data,updated_at").eq("user_id", uid).in("kind", ["buffer:channels", "buffer:posts", "buffer:error"]).limit(2000),
    db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "autopost:%").limit(3000),
    db.from("provider_configs").select("settings,updated_at").eq("user_id", uid).like("provider", "pack:%").gte("updated_at", since24).limit(500),
  ]);

  // VPS
  const agent = agentQ.data;
  const ageMin = agent?.last_seen_at ? (now.getTime() - Date.parse(agent.last_seen_at)) / 60_000 : Infinity;
  if (!agent) alerts.push({ id: "vps_missing", severity: "critical", text: "VPS не подключён — запись, упаковка и публикация не работают." });
  else if (ageMin > 10) alerts.push({ id: "vps_offline", severity: "critical", text: `VPS не на связи уже ${Math.round(ageMin)} мин — запись, упаковка и публикация стоят. Проверь сервер.` });
  const failed = agent ? failedServices(agent.services as Record<string, ServiceInfo>) : [];
  if (failed.length) alerts.push({ id: `services:${failed.sort().join(",")}`, severity: "critical", text: `На VPS упали службы: ${failed.join(", ")}.` });

  // Recorder heartbeat while a channel is live
  for (const m of monQ.data ?? []) {
    if (m.media_mode !== "recorder" || m.observation !== "live") continue;
    const at = Date.parse(String((m.recorder_state as { at?: string } | null)?.at ?? ""));
    if (!Number.isFinite(at) || now.getTime() - at > 5 * 60_000)
      alerts.push({ id: `recorder_stale:${m.id}`, severity: "warning", text: `${m.channel_title || m.input} в эфире, но рекордер не отвечает — моменты теряются.` });
  }

  // Recording losses
  const hls = hlQ.data ?? [];
  const done = hls.filter((h) => h.status === "done").length;
  const lost = hls.filter((h) => h.status === "unavailable" && LOST_RE.test(String(h.detail ?? ""))).length;
  if (lost >= 10 && lost > done * 0.3) alerts.push({ id: "rec_losses", severity: "warning", text: `За сутки потеряно ${lost} моментов из‑за дыр в записи (клипов сделано ${done}).` });

  // fal budget
  const ai = (aiQ.data?.settings ?? {}) as { day?: string; spent_usd?: number; daily_cap_usd?: number };
  const cap = Number(ai.daily_cap_usd ?? 2);
  if (ai.day === now.toISOString().slice(0, 10) && Number(ai.spent_usd ?? 0) >= cap)
    alerts.push({ id: "ai_cap", severity: "warning", text: `Дневной лимит fal ($${cap}) исчерпан — анализ эфиров на паузе до полуночи по UTC.` });

  // Buffer / autopost
  const mirror = mirrorQ.data ?? [];
  const bufErr = mirror.find((m) => m.kind === "buffer:error")?.data as { error?: string } | undefined;
  if (bufErr?.error) alerts.push({ id: "buffer_error", severity: "critical", text: `Buffer: ${String(bufErr.error).slice(0, 200)}` });
  const ap = (apQ.data?.settings ?? {}) as { enabled?: boolean; accounts?: Record<string, { enabled?: boolean }>; last_run?: string };
  const ledger = (ledgerQ.data ?? []).map((r) => r.settings as { account?: string; state?: string; at?: string });
  if (ap.enabled) {
    if (ap.last_run && now.getTime() - Date.parse(ap.last_run) > 2 * H)
      alerts.push({ id: "autopost_stalled", severity: "critical", text: `Автопостинг не запускался ${Math.round((now.getTime() - Date.parse(ap.last_run)) / H)} ч — сайт или cron не работает.` });
    for (const [acc, rule] of Object.entries(ap.accounts ?? {})) {
      if (rule?.enabled === false) continue;
      const ch = mirror.find((m) => m.kind === "buffer:channels" && m.row_key === acc);
      const d = (ch?.data ?? {}) as { name?: string; disconnected?: boolean; locked?: boolean; paused?: boolean };
      const name = d.name ? `@${d.name}` : acc.slice(0, 6);
      if (!ch) { alerts.push({ id: `account_missing:${acc}`, severity: "critical", text: `Аккаунт ${name} пропал из Buffer — посты на него не уходят.` }); continue; }
      if (d.disconnected || d.locked) alerts.push({ id: `account_off:${acc}`, severity: "critical", text: `${name} отключён в Buffer${d.locked ? " (заблокирован)" : ""} — переподключи аккаунт.` });
      else if (d.paused) alerts.push({ id: `account_paused:${acc}`, severity: "warning", text: `Очередь ${name} в Buffer на паузе.` });
      const waiting = mirror.filter((m) => m.kind === "buffer:posts" && (m.data as { channel?: string; status?: string }).channel === acc && (m.data as { status?: string }).status === "scheduled").length;
      const lastSub = Math.max(0, ...ledger.filter((l) => l.account === acc && l.state !== "failed").map((l) => Date.parse(l.at ?? "") || 0));
      if (waiting === 0 && now.getTime() - Date.parse(ch.updated_at) < 3 * H && now.getTime() - lastSub > 12 * H)
        alerts.push({ id: `queue_empty:${acc}`, severity: "warning", text: `Очередь ${name} пуста больше 12 ч — нет подходящих клипов. Нужны стримеры этой категории в эфире.` });
    }
    const failedSubs = ledger.filter((l) => l.state === "failed" && l.at && now.getTime() - Date.parse(l.at) < 6 * H).length;
    if (failedSubs >= 2) alerts.push({ id: "autopost_failures", severity: "warning", text: `За 6 ч не ушло в Buffer ${failedSubs} поста — проверь вкладку TikTok.` });
  }
  const packFails = (packQ.data ?? []).filter((p) => (p.settings as { state?: string }).state === "failed").length;
  if (packFails >= 3) alerts.push({ id: "pack_failures", severity: "warning", text: `За сутки не удалось упаковать ${packFails} клипов — проверь VPS.` });

  return { at: now.toISOString(), alerts, digest: digestFor(now, hls.length, done, lost, ledger, mirror, ai) };
}

/** Morning digest (from 09:00 Oslo) about the previous local day; null before 09:00. */
function digestFor(now: Date, moments: number, clips: number, lost: number, ledger: { account?: string; state?: string; at?: string }[],
  mirror: { kind: string; row_key: string; data: unknown }[], ai: { spent_usd?: number; prev?: { day?: string; spent_usd?: number } }): HealthReport["digest"] {
  const localHour = new Date(now.getTime() + tzOffsetMinutes(now) * 60_000).getUTCHours();
  if (localHour < 9) return null;
  const today = localYmd(now), yesterday = localYmd(new Date(now.getTime() - 24 * H));
  const names = new Map(mirror.filter((m) => m.kind === "buffer:channels").map((m) => [m.row_key, (m.data as { name?: string }).name ?? m.row_key.slice(0, 6)]));
  const subs = ledger.filter((l) => l.state !== "failed" && l.at && localYmd(new Date(l.at)) === yesterday);
  const perAcc = [...names.entries()].map(([id, n]) => `${n}: ${subs.filter((l) => l.account === id).length}`).join(", ");
  // Published yesterday with Buffer's metrics (views keep growing; this is a snapshot).
  const sent = mirror.filter((m) => m.kind === "buffer:posts").map((m) => m.data as { status?: string; due_at?: string; channel?: string; text?: string; metrics?: { type?: string; value?: number }[] })
    .filter((p) => p.status === "sent" && p.due_at && localYmd(new Date(p.due_at)) === yesterday);
  const views = (p: (typeof sent)[number]) => Number(p.metrics?.find((x) => x.type === "views")?.value ?? 0);
  const best = [...sent].sort((a, b) => views(b) - views(a))[0];
  const totalViews = sent.reduce((s, p) => s + views(p), 0);
  const spent = ai.prev?.day ? ` · fal вчера $${Number(ai.prev.spent_usd ?? 0).toFixed(2)}` : "";
  const lines = [
    `📊 Inverk Clips за ${yesterday}`,
    `Отправлено в Buffer: ${subs.length} (${perAcc || "—"})`,
    `Вышло в TikTok: ${sent.length}${sent.length ? `, просмотров пока ${totalViews}` : ""}`,
    best && views(best) > 0 ? `Лучший: ${names.get(best.channel ?? "") ?? ""} — ${views(best)} просм. «${String(best.text ?? "").split("\n")[0]!.slice(0, 70)}»` : "",
    `Моментов за 24 ч: ${moments}, клипов ${clips}${lost ? `, потеряно записью ${lost}` : ""}${spent}`,
  ].filter(Boolean);
  return { date: today, text: lines.join("\n") };
}
