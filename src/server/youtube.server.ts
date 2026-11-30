// YouTube Shorts autoposting: each connected channel takes its categories' best current packages at an even daily pace.
// Same safety gate and design freshness as TikTok; a clip may go to TikTok AND YouTube, but to YouTube only once.
// Uploads are VPS commands (`youtube.upload`); the ledger row "ytpost:<packed job>" is the barrier, ambiguous outcomes
// stay reserved (never re-uploaded automatically), definite rejections free the clip.
import { localYmd, tzOffsetMinutes } from "@/lib/autopost";
import { sanitizeYoutube, shortsMeta, ytDue, YT_LEDGER, type YoutubeSettings } from "@/lib/youtube";
import { agentSupportsYoutube } from "@/lib/vps-ops";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export type YtLedger = { job_id: string; src: string; channel: string; state: "submitting" | "submitted" | "uploaded" | "ambiguous"; at: string; cmd_id?: string; video_id?: string; url?: string; title?: string; error?: string };
const RUN_EVERY_MS = 10 * 60_000, STUCK_MS = 5 * 60_000, MAX_UPLOADS = 2, MAX_SAFETY = 3;

export async function getYoutube(db: Db, uid: string): Promise<YoutubeSettings> {
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "youtube").maybeSingle();
  return sanitizeYoutube(data?.settings);
}
export async function saveYoutube(db: Db, uid: string, s: YoutubeSettings) {
  await db.from("provider_configs").upsert({ user_id: uid, provider: "youtube", settings: s as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
}
export async function ytLedger(db: Db, uid: string): Promise<YtLedger[]> {
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", `${YT_LEDGER}%`).limit(3000);
  return (data ?? []).map((r) => r.settings as YtLedger).filter((l) => l?.job_id);
}

export async function runYoutube(db: Db, uid: string, force = false): Promise<string> {
  const s = await getYoutube(db, uid); const now = new Date();
  if (!s.enabled) return "выключен";
  if (!force && s.last_run && now.getTime() - Date.parse(s.last_run) < RUN_EVERY_MS) return "рано";
  const note = async (msg: string) => { await saveYoutube(db, uid, { ...(await getYoutube(db, uid)), last_run: now.toISOString(), last_note: msg }); return msg; };
  await saveYoutube(db, uid, { ...s, last_run: now.toISOString() });

  const { data: agent } = await db.from("vps_agents").select("id,agent_version,last_seen_at").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
  if (!agent?.last_seen_at || now.getTime() - Date.parse(agent.last_seen_at) > 75_000) return note("ждём: VPS не на связи");
  if (!agentSupportsYoutube(agent.agent_version)) return note("нужен агент VPS 1.11 — обновите агент");
  const { data: chRows } = await db.from("vps_mirror").select("row_key,data").eq("agent_id", agent.id).eq("kind", "youtube:channels");
  const connected = new Map((chRows ?? []).map((r) => [r.row_key, r.data as { title?: string; error?: string | null }]));

  // Resolve earlier uploads from their commands.
  let ledger = await ytLedger(db, uid);
  const save = (l: YtLedger) => db.from("provider_configs").update({ settings: l as never, updated_at: now.toISOString() }).eq("user_id", uid).eq("provider", `${YT_LEDGER}${l.job_id}`);
  const drop = (l: YtLedger) => db.from("provider_configs").delete().eq("user_id", uid).eq("provider", `${YT_LEDGER}${l.job_id}`);
  const gone = new Set<string>();
  for (const l of ledger.filter((x) => x.state === "submitting" && !x.cmd_id && now.getTime() - Date.parse(x.at) > STUCK_MS)) {
    const { data: cmd } = await db.from("vps_commands").select("id").eq("user_id", uid).eq("idem_key", `yt:${l.job_id}:${l.channel}`).maybeSingle();
    if (cmd) { l.state = "submitted"; l.cmd_id = cmd.id; await save(l); } else { await drop(l); gone.add(l.job_id); }
  }
  const pendingCmd = ledger.filter((l) => l.state === "submitted" && l.cmd_id).map((l) => l.cmd_id!);
  if (pendingCmd.length) {
    const { data: cmds } = await db.from("vps_commands").select("id,status,result,error").in("id", pendingCmd).in("status", ["done", "failed"]);
    for (const c of cmds ?? []) {
      const l = ledger.find((x) => x.cmd_id === c.id)!;
      if (c.status === "done") { const r = c.result as { video_id?: string; url?: string }; Object.assign(l, { state: "uploaded", video_id: r?.video_id, url: r?.url }); await save(l); }
      else if (/ambiguous/i.test(c.error ?? "")) { Object.assign(l, { state: "ambiguous", error: String(c.error).slice(0, 200) }); await save(l); }
      else { await drop(l); gone.add(l.job_id); }
    }
  }
  ledger = ledger.filter((l) => !gone.has(l.job_id));
  const used = new Set(ledger.flatMap((l) => [l.job_id, l.src]));

  const off = tzOffsetMinutes(now); const today = localYmd(now);
  const local = new Date(now.getTime() + off * 60_000); const localMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const { packedPool, makeCaption } = await import("./autopost.server");
  const { ensureSafe } = await import("./safety.server");
  const { all } = await packedPool(db, uid);
  const log: string[] = []; let uploads = 0, checks = 0;
  for (const [cid, rule] of Object.entries(s.channels)) {
    if (uploads >= MAX_UPLOADS) break;
    const ch = connected.get(cid); if (!ch) continue;
    const mine = ledger.filter((l) => l.channel === cid);
    const todayN = mine.filter((l) => localYmd(new Date(l.at)) === today).length;
    const last = mine.reduce<number | null>((m, l) => Math.max(m ?? 0, Date.parse(l.at)), null);
    if (!ytDue(rule, localMin, todayN, last, now.getTime())) continue;
    const name = ch.title ?? cid.slice(0, 8);
    const cands = all.filter((p) => p.category && rule.categories.includes(p.category) && !used.has(p.job_id) && !used.has(p.src));
    let pick: (typeof cands)[number] | null = null;
    for (const p of cands) {
      if (checks >= MAX_SAFETY) break;
      checks++;
      if ((await ensureSafe(db, uid, { id: p.job_id, output_path: p.output_path, src: p.src })).verdict === "ok") { pick = p; break; }
    }
    if (!pick) { log.push(`${name}: нет подходящих клипов`); continue; }
    if (!pick.output_path) continue;
    used.add(pick.job_id); used.add(pick.src);
    const { data: job } = await db.from("jobs").select("caption").eq("id", pick.job_id).eq("user_id", uid).maybeSingle();
    const caption = job?.caption || await makeCaption(db, uid, { src: pick.src, monitor_id: pick.monitor_id, reason: pick.reason, category: pick.category }, "");
    const meta = shortsMeta(caption);
    const row: YtLedger = { job_id: pick.job_id, src: pick.src, channel: cid, state: "submitting", at: now.toISOString(), title: meta.title };
    const { error: dup } = await db.from("provider_configs").insert({ user_id: uid, provider: `${YT_LEDGER}${pick.job_id}`, settings: row as never });
    if (dup) continue;
    const { data: signed } = await db.storage.from("outputs").createSignedUrl(pick.output_path, 2 * 86400);
    if (!signed?.signedUrl) { await drop(row); continue; }
    const idem_key = `yt:${pick.job_id}:${cid}`;
    await db.from("vps_commands").upsert({ user_id: uid, agent_id: agent.id, op: "youtube.upload", idem_key,
      args: { job_id: pick.job_id, channel_id: cid, video_url: signed.signedUrl, title: meta.title, description: meta.description, tags: meta.tags, privacy: s.privacy, category_id: "20" } as never },
      { onConflict: "user_id,idem_key", ignoreDuplicates: true });
    const { data: cmd } = await db.from("vps_commands").select("id").eq("user_id", uid).eq("idem_key", idem_key).maybeSingle();
    if (cmd) { row.state = "submitted"; row.cmd_id = cmd.id; await save(row); }
    uploads++; log.push(`${name}: «${meta.title.slice(0, 40)}»`);
  }
  return note(log.join(" · ") || "нет свободных слотов");
}
