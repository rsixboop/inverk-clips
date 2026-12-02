// Autoposting: every enabled TikTok account (a Buffer channel) gets packaged clips from its own streamers at its own
// local time slots. Runs from the minute cron (at most every 10 min) or on demand. Guarantees:
// - one clip is posted to at most one account (ledger row "autopost:<packed job>" inserted BEFORE submitting);
// - one submission per account slot; at most MAX_SUBMITS per run (Buffer requests are rate limited);
// - submissions reuse the owner's tiktokPost path (agent re-checks the channel; ambiguous outcomes never replayed);
// - when an account's pool is short, the best fresh raw clips of its streamers are queued for packaging (daily cap).
import { AUTOPOST_DEFAULTS, DEFAULT_RULE, upcomingSlots, rankScore, ratedRank, composeCaption, localYmd, queueAllowance, fitsAccount, type AutopostSettings, type RawCandidate } from "@/lib/autopost";
import { agentSupportsQueue, agentSupportsDelete } from "@/lib/vps-ops";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
async function admin(): Promise<Db> { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export const LEDGER = "autopost:";
const RUN_EVERY_MS = 10 * 60_000, MAX_SUBMITS = 3, FRESH_MS = 120 * 3600_000, STUCK_MS = 5 * 60_000, MAX_SAFETY_CHECKS = 4, MAX_REPACKS = 4;
export type LedgerRow = { job_id: string; src_job?: string | undefined; account: string; due_at: string | null; mode: string; state: "submitting" | "submitted" | "failed" | "removed"; removed_at?: string | undefined; cmd_id?: string | undefined; caption?: string | undefined; error?: string | undefined; at: string };

export async function getAutopost(uid: string): Promise<AutopostSettings> {
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", "autopost").maybeSingle();
  const s = { ...AUTOPOST_DEFAULTS, ...((data?.settings ?? {}) as Partial<AutopostSettings>) };
  for (const k of Object.keys(s.accounts)) s.accounts[k] = { ...DEFAULT_RULE, ...s.accounts[k] };
  return s;
}
export async function saveAutopost(uid: string, s: AutopostSettings) {
  const db = await admin();
  await db.from("provider_configs").upsert({ user_id: uid, provider: "autopost", settings: s as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
}

export async function listLedger(uid: string) {
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", `${LEDGER}%`).order("updated_at", { ascending: false }).limit(200);
  const rows = (data ?? []).map((r) => r.settings as LedgerRow);
  const ids = rows.map((r) => r.cmd_id).filter(Boolean) as string[];
  const { data: cmds } = ids.length ? await db.from("vps_commands").select("id,status,result,error").in("id", ids) : { data: [] };
  const byId = new Map((cmds ?? []).map((c) => [c.id, c]));
  const { data: posts } = await db.from("vps_mirror").select("row_key,data").eq("user_id", uid).eq("kind", "buffer:posts").limit(1000);
  const postBy = new Map((posts ?? []).map((p) => [p.row_key, p.data as { status?: string; due_at?: string | null; sent_at?: string | null; external_link?: string | null }]));
  return rows.map((r) => {
    const command = r.cmd_id ? byId.get(r.cmd_id) ?? null : null;
    const postId = (command?.result as { post_id?: string } | null)?.post_id;
    return { ...r, command, buffer: postId ? postBy.get(postId) ?? null : null };
  });
}

/** Cron entry: every owner with autoposting enabled. `force` skips the 10-minute pacing (owner pressed "run now"). */
export async function drainAutopost(budgetMs = 15_000, onlyUser?: string, force = false) {
  const db = await admin(); const t0 = Date.now();
  let q = db.from("provider_configs").select("user_id").eq("provider", "autopost").eq("settings->>enabled", "true");
  if (onlyUser) q = q.eq("user_id", onlyUser);
  const { data: owners } = await q;
  const notes: Record<string, string> = {};
  for (const o of owners ?? []) {
    if (Date.now() - t0 > budgetMs) break;
    try { notes[o.user_id] = await runOwner(db, o.user_id, force); }
    catch (e) { notes[o.user_id] = `ошибка: ${(e as Error).message.slice(0, 200)}`; }
  }
  // YouTube Shorts run on their own switch and pace, after TikTok.
  let yq = db.from("provider_configs").select("user_id").eq("provider", "youtube").eq("settings->>enabled", "true");
  if (onlyUser) yq = yq.eq("user_id", onlyUser);
  const { data: ytOwners } = await yq;
  const { runYoutube } = await import("./youtube.server");
  for (const o of ytOwners ?? []) {
    if (Date.now() - t0 > budgetMs) break;
    try { const n = await runYoutube(db, o.user_id, force); notes[o.user_id] = [notes[o.user_id], `YouTube: ${n}`].filter(Boolean).join(" · "); }
    catch (e) { console.error("youtube autopost", e); }
  }
  return notes;
}

async function runOwner(db: Db, uid: string, force: boolean): Promise<string> {
  const s = await getAutopost(uid); const now = new Date();
  if (!s.enabled) return "выключен";
  if (!force && s.last_run && now.getTime() - Date.parse(s.last_run) < RUN_EVERY_MS) return "рано";
  const note = (msg: string) => getAutopost(uid).then((cur) => saveAutopost(uid, { ...cur, last_run: now.toISOString(), last_note: msg })).then(() => msg);
  s.last_run = now.toISOString(); await saveAutopost(uid, s); // pace first: a failing run never loops every minute

  const { data: agent } = await db.from("vps_agents").select("id,agent_version,last_seen_at").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
  if (!agent?.last_seen_at || now.getTime() - Date.parse(agent.last_seen_at) > 75_000) return note("ждём: VPS не на связи");
  const { data: mirror } = await db.from("vps_mirror").select("kind,row_key,data,updated_at").eq("agent_id", agent.id).in("kind", ["buffer:channels", "buffer:error", "buffer:posts"]);
  const bufErr = (mirror ?? []).find((m) => m.kind === "buffer:error")?.data as { retry_at?: string } | undefined;
  if (bufErr?.retry_at && Date.parse(bufErr.retry_at) > now.getTime()) return note(`ждём: лимит Buffer до ${bufErr.retry_at}`);
  const channels = new Map((mirror ?? []).filter((m) => m.kind === "buffer:channels" && (m.data as { service?: string }).service === "tiktok").map((m) => [m.row_key, m.data as { name?: string; disconnected?: boolean }]));

  // Ledger: what is already posted/reserved.
  const { data: led } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", `${LEDGER}%`).limit(2000);
  let ledger = (led ?? []).map((r) => r.settings as LedgerRow);
  const log0: string[] = [];
  // A run cut off between the ledger barrier and the Buffer command leaves "submitting" without cmd_id. Every Buffer
  // write goes through one vps_command (idem key tiktok:<job>:<channel>:…), so after STUCK_MS: adopt that command if
  // it exists, otherwise nothing reached Buffer and the clip/slot are freed.
  const freed = new Set<string>();
  for (const l of ledger.filter((x) => x.state === "submitting" && !x.cmd_id && now.getTime() - Date.parse(x.at) > STUCK_MS)) {
    const { data: cmd } = await db.from("vps_commands").select("id").eq("user_id", uid).like("idem_key", `tiktok:${l.job_id}:${l.account}:%`).limit(1).maybeSingle();
    if (cmd) { l.state = "submitted"; l.cmd_id = cmd.id; await db.from("provider_configs").update({ settings: l as never, updated_at: now.toISOString() }).eq("user_id", uid).eq("provider", `${LEDGER}${l.job_id}`).eq("settings->>state", "submitting"); }
    else { await db.from("provider_configs").delete().eq("user_id", uid).eq("provider", `${LEDGER}${l.job_id}`).eq("settings->>state", "submitting"); freed.add(l.job_id); }
  }
  ledger = ledger.filter((l) => !freed.has(l.job_id));
  // Definite rejections (no Buffer post was created) free the clip and the slot; ambiguous outcomes stay reserved.
  const subIds = ledger.filter((l) => l.state === "submitted" && l.cmd_id).map((l) => l.cmd_id!);
  if (subIds.length) {
    const { data: cmds } = await db.from("vps_commands").select("id,status,error").in("id", subIds).eq("status", "failed");
    const dead = new Set((cmds ?? []).filter((c) => !/ambiguous/i.test(c.error ?? "")).map((c) => c.id));
    for (const l of ledger.filter((x) => x.cmd_id && dead.has(x.cmd_id))) await db.from("provider_configs").delete().eq("user_id", uid).eq("provider", `${LEDGER}${l.job_id}`);
    ledger = ledger.filter((l) => !(l.cmd_id && dead.has(l.cmd_id)));
  }
  // Published, then deleted by the owner on TikTok (agent 1.13 marks Buffer posts `tiktok_gone` via TikTok oEmbed):
  // the post no longer fills the day's plan, so it stops counting toward per_day and the plan is refilled with
  // another clip. The clip itself stays used (it was muted/removed once; it is not re-posted anywhere).
  const goneIds = (mirror ?? []).filter((m) => m.kind === "buffer:posts" && (m.data as { tiktok_gone?: boolean }).tiktok_gone).map((m) => m.row_key);
  if (goneIds.length) {
    const { data: gc } = await db.from("vps_commands").select("id,result").eq("user_id", uid).in("op", ["buffer.ready_post", "buffer.create_draft"]).in("result->>post_id", goneIds);
    const goneCmd = new Set((gc ?? []).map((c) => c.id as string));
    for (const l of ledger.filter((x) => x.cmd_id && goneCmd.has(x.cmd_id) && x.state !== "removed")) {
      l.state = "removed"; l.removed_at = now.toISOString();
      await db.from("provider_configs").update({ settings: l as never, updated_at: now.toISOString() }).eq("user_id", uid).eq("provider", `${LEDGER}${l.job_id}`);
      log0.push(`удалён в TikTok → замена: «${(l.caption ?? "").split("\n")[0]!.slice(0, 40)}»`);
    }
  }
  const usedJobs = new Set(ledger.flatMap((l) => [l.job_id, l.src_job ?? ""]));
  // due_at is the pacing slot for both modes (drafts too), so a slot is never filled twice.
  const takenSlots = new Set(ledger.filter((l) => l.state !== "failed" && l.due_at).map((l) => `${l.account}|${l.due_at}`));

  const { all: allPacked, repack: allRepack } = await packedPool(db, uid);
  const pool = allPacked.filter((p) => !usedJobs.has(p.job_id) && !usedJobs.has(p.src));
  const repack = allRepack.filter((src) => !usedJobs.has(src));
  for (const src of repack.slice(0, MAX_REPACKS)) { try { await requestPack(uid, src); } catch { /* source gone */ } }

  // Content safety (owner rule): a clip is posted only after a vision check found no nudity; blocked clips never return.
  const { ensureSafe } = await import("./safety.server");
  const unsafe = new Set<string>(); let safetyChecks = 0;
  const safePick = async (cands: typeof pool, reservedSet: Set<string>) => {
    for (const p of cands) {
      if (reservedSet.has(p.job_id) || unsafe.has(p.job_id)) continue;
      if (safetyChecks >= MAX_SAFETY_CHECKS) return null;
      safetyChecks++;
      const v = await ensureSafe(db, uid, { id: p.job_id, output_path: p.output_path, src: p.src });
      if (v.verdict === "ok") return p;
      unsafe.add(p.job_id);
      if (v.verdict === "blocked") log.push(`клип ${p.job_id.slice(0, 8)} не опубликован: ${v.reason || "нагота"}`);
    }
    return null;
  };
  const reserved = new Set<string>(); let submits = 0; const log: string[] = [...log0]; const deficits: Record<string, number> = {};
  if (repack.length) log.push(`перерисовываю под текущее оформление: ${Math.min(repack.length, MAX_REPACKS)} из ${repack.length}`);
  for (const [account, rule] of Object.entries(s.accounts)) {
    if (!rule.enabled || (!rule.categories.length && !rule.monitors.length)) continue;
    const ch = channels.get(account);
    if (!ch) { log.push(`${account.slice(0, 6)}: нет в Buffer`); continue; }
    if (ch.disconnected) { log.push(`@${ch.name}: отключён в Buffer`); continue; }
    const mine = pool.filter((p) => fitsAccount(rule, p) && !reserved.has(p.job_id));
    let free: (Date | null)[];
    if (rule.mode === "queue") {
      // Buffer picks the time (its posting schedule, tuned to the audience); we only pace the volume.
      if (!agentSupportsQueue(agent.agent_version)) { log.push(`@${ch.name}: очередь Buffer требует агент 1.6`); continue; }
      const today = localYmd(now);
      // A post submitted on an earlier day and deleted on TikTok in the last 24 h is replaced today as well.
      const credit = ledger.filter((l) => l.account === account && l.state === "removed" && l.removed_at && now.getTime() - Date.parse(l.removed_at) < 86_400_000 && localYmd(new Date(l.at)) !== today).length;
      const submittedToday = Math.max(0, ledger.filter((l) => l.account === account && l.state !== "failed" && l.state !== "removed" && localYmd(new Date(l.at)) === today).length - credit);
      const chUpdated = (mirror ?? []).find((m) => m.kind === "buffer:channels" && m.row_key === account)?.updated_at ?? new Date(0).toISOString();
      const waiting = (mirror ?? []).filter((m) => m.kind === "buffer:posts" && (m.data as { channel?: string; status?: string }).channel === account && (m.data as { status?: string }).status === "scheduled").length
        + ledger.filter((l) => l.account === account && l.state !== "failed" && l.state !== "removed" && Date.parse(l.at) > Date.parse(chUpdated)).length; // sent after the last Buffer sync
      free = Array.from({ length: queueAllowance(rule, submittedToday, waiting) }, () => null);
    } else {
      free = upcomingSlots(rule.times, now).filter((d) => !takenSlots.has(`${account}|${d.toISOString()}`));
    }
    deficits[account] = Math.max(0, free.length - mine.length);
    for (const slot of free) {
      if (submits >= MAX_SUBMITS) break;
      const pick = await safePick(mine, reserved); if (!pick) break;
      reserved.add(pick.job_id); submits++;
      const r = await submitOne(db, uid, agent.id, account, ch.name ?? "", rule, pick, slot);
      log.push(r);
    }
  }
  // Every post still waiting in the Buffer queue keeps being checked: a clip the owner 👎'd or that fails the
  // nudity/speech checks after it was queued (GTA posts waited 3 days and went out muted, 2026-12-02) is withdrawn
  // from Buffer (agent 1.15 `buffer.delete_post`) and its plan slot is refilled.
  const queued = ledger.filter((x) => x.state === "submitted" && x.cmd_id);
  if (queued.length) {
    const { data: qc } = await db.from("vps_commands").select("id,result").eq("user_id", uid).in("id", queued.map((l) => l.cmd_id!));
    const postOf = new Map((qc ?? []).map((c) => [c.id as string, (c.result as { post_id?: string } | null)?.post_id ?? null]));
    const waiting = new Set((mirror ?? []).filter((m) => m.kind === "buffer:posts" && (m.data as { status?: string }).status === "scheduled").map((m) => m.row_key));
    const inQueue = queued.filter((l) => { const pid = postOf.get(l.cmd_id!); return pid && waiting.has(pid); });
    const { getRatings } = await import("./ratings.server");
    const rated = await getRatings(db, uid, inQueue.map((l) => l.src_job ?? l.job_id));
    const { getSafety } = await import("./safety.server");
    const canDelete = agentSupportsDelete(agent.agent_version);
    for (const l of inQueue) {
      const src = l.src_job ?? l.job_id; let why: string | null = rated.get(src)?.v === -1 ? "👎 в ленте" : null;
      if (!why) {
        // Cached verdicts cost nothing; a missing or outdated (stricter rule) check is one AI call, ≤ MAX per run.
        if (!(await getSafety(db, uid, l.job_id))) { if (safetyChecks >= MAX_SAFETY_CHECKS) continue; safetyChecks++; }
        const { data: j } = await db.from("jobs").select("output_path").eq("id", l.job_id).eq("user_id", uid).maybeSingle();
        const v = await ensureSafe(db, uid, { id: l.job_id, output_path: j?.output_path ?? null, src });
        if (v.verdict === "blocked") why = v.reason;
      }
      if (!why) continue;
      const pid = postOf.get(l.cmd_id!)!;
      if (!canDelete) { log.push(`⚠️ в очереди Buffer клип, который нельзя постить (${why.slice(0, 80)}) — обновите агент до 1.15 или удалите вручную`); continue; }
      await db.from("vps_commands").upsert({ user_id: uid, agent_id: agent.id, op: "buffer.delete_post", args: { post_id: pid } as never, idem_key: `buffer.delete:${pid}` }, { onConflict: "user_id,idem_key", ignoreDuplicates: true });
      l.state = "removed"; l.removed_at = now.toISOString();
      await db.from("provider_configs").update({ settings: { ...l, withdrawn: why.slice(0, 200) } as never, updated_at: now.toISOString() }).eq("user_id", uid).eq("provider", `${LEDGER}${l.job_id}`);
      log.push(`убран из очереди Buffer: «${(l.caption ?? "").split("\n")[0]!.slice(0, 40)}» — ${why.slice(0, 60)}`);
    }
  }
  const packed_now = await topUpPacks(db, uid, s, deficits);
  return note([...log, packed_now ? `в упаковку: ${packed_now}` : ""].filter(Boolean).join(" · ") || "нет свободных слотов");
}

export type PoolItem = { job_id: string; src: string; output_path: string | null; category: string | null; monitor_id: string; rank: number; reason: string | null };
/** Finished, current-design packages of live clips (not 👎, streamer not removed), best first; `repack` = sources whose
 *  package is outdated and must be re-rendered before posting. Shared by TikTok autopost and YouTube. */
export async function packedPool(db: Db, uid: string): Promise<{ all: PoolItem[]; repack: string[] }> {
  // Packed pool with its source highlight (monitor + ranking signals).
  const { data: packed } = await db.from("jobs").select("id,plan,caption,created_at,output_path").eq("user_id", uid).eq("route", "live").eq("status", "completed").not("plan->>packaged_from", "is", null).order("created_at", { ascending: false }).limit(300);
  const srcIds = (packed ?? []).map((j) => (j.plan as { packaged_from: string }).packaged_from);
  const { data: hls } = srcIds.length ? await db.from("live_highlights").select("job_id,monitor_id,trigger,score,chatters,created_at,reason").in("job_id", srcIds).eq("status", "done") : { data: [] }; // "unavailable" = fragment or withdrawn
  // Removed (archived) streamers are never posted (owner removed xQc 2026-11-30).
  const { data: gone } = await db.from("live_monitors").select("id").eq("user_id", uid).not("archived_at", "is", null);
  const archived = new Set((gone ?? []).map((m) => m.id as string));
  const hlBy = new Map((hls ?? []).filter((h) => !archived.has(h.monitor_id as string)).map((h) => [h.job_id as string, h]));
  const { getRatings } = await import("./ratings.server");
  const ratings = await getRatings(db, uid, srcIds);
  // Only post packages rendered with the current design / owner style; outdated ones are re-rendered first.
  const { packOutdated, requestPack } = await import("./pack.server");
  const [{ data: packRows }, { data: styleRow }, { data: agentRow }] = await Promise.all([
    srcIds.length ? db.from("provider_configs").select("provider,settings").eq("user_id", uid).in("provider", srcIds.map((id) => `pack:${id}`)) : Promise.resolve({ data: [] as { provider: string; settings: unknown }[] }),
    db.from("provider_configs").select("updated_at").eq("user_id", uid).eq("provider", "pack_style").maybeSingle(),
    db.from("vps_agents").select("info").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const packOf = new Map((packRows ?? []).map((r) => [r.provider.slice(5), r.settings as { state?: string; design?: number; style_at?: string | null; brand_font?: boolean }]));
  const fontsNow = (agentRow?.info as { fonts?: boolean } | null)?.fonts === true;
  // Audience feedback (real TikTok views) softly re-weights streamers once enough posts have settled.
  const { audience: loadAudience, streamerFactor } = await import("./audience.server");
  const aud = await loadAudience(db, uid).catch(() => null);
  const repack: string[] = [];
  const all = (packed ?? []).flatMap((j) => {
    const src = (j.plan as { packaged_from: string }).packaged_from; const h = hlBy.get(src);
    if (!h) return [];
    const pk = packOf.get(src);
    if (!pk || pk.state !== "done") return []; // being (re-)rendered
    if (packOutdated(pk, styleRow?.updated_at ?? null, fontsNow)) { repack.push(src); return []; }
    const category = ((j.plan as { category?: { id?: string | null } | null }).category?.id) ?? null;
    const rank = ratedRank(rankScore({ job_id: src, monitor_id: h.monitor_id, trigger: h.trigger, score: Number(h.score), chatters: h.chatters, created_at: h.created_at }), ratings.get(src)?.v);
    if (rank === null) return []; // owner 👎 in the feed
    return [{ job_id: j.id, src, output_path: j.output_path as string | null, category, monitor_id: h.monitor_id as string, rank: rank * streamerFactor(aud, h.monitor_id as string), reason: h.reason as string | null }];
  }).sort((a, b) => b.rank - a.rank);
  return { all, repack };
}

async function submitOne(db: Db, uid: string, agentId: string, account: string, name: string, rule: AutopostSettings["accounts"][string], pick: { job_id: string; src: string; monitor_id: string; reason: string | null; category?: string | null | undefined }, slot: Date | null): Promise<string> {
  const key = `${LEDGER}${pick.job_id}`; const at = new Date().toISOString();
  const base: LedgerRow = { job_id: pick.job_id, src_job: pick.src, account, due_at: slot ? slot.toISOString() : null, mode: rule.mode, state: "submitting", at };
  // Barrier: the unique (user, provider) row makes a second run/account unable to take the same clip.
  // Caption first (slow AI call), so the barrier→command window stays short if the Worker is cut off.
  const caption = await makeCaption(db, uid, { ...pick, category: pick.category ?? null }, rule.hashtags);
  const { error: dup } = await db.from("provider_configs").insert({ user_id: uid, provider: key, settings: base as never });
  if (dup) return `@${name}: клип уже занят`;
  await db.from("jobs").update({ caption }).eq("id", pick.job_id).eq("user_id", uid);
  try {
    const { bufferOperation } = await import("./tiktok-buffer.server");
    const thumb = await coverOffsetMs(db, uid, pick.job_id).catch(() => null);
    const r = await bufferOperation(uid, "tiktokPost", { agent_id: agentId, job_id: pick.job_id, channel_id: account, authorized_channel_id: account, text: caption,
      mode: rule.mode, ...(rule.mode === "schedule" && slot ? { due_at: slot.toISOString() } : {}), ...(thumb != null ? { thumbnail_offset_ms: thumb } : {}) }) as { command_id?: string };
    await db.from("provider_configs").update({ settings: { ...base, state: "submitted", cmd_id: r.command_id, caption } as never, updated_at: new Date().toISOString() }).eq("user_id", uid).eq("provider", key);
    return `@${name}: ${rule.mode === "queue" ? "в очередь Buffer" : rule.mode === "schedule" && slot ? `на ${slot.toISOString().slice(11, 16)} UTC` : "черновик"}`;
  } catch (e) {
    // Rejected before any Buffer command existed (validation, agent check): free the clip for a later run.
    await db.from("provider_configs").delete().eq("user_id", uid).eq("provider", key);
    return `@${name}: ${(e as Error).message.slice(0, 120)}`;
  }
}

/** TikTok cover: the contact-sheet tile the safety check picked, as a time in the finished package (ms). */
async function coverOffsetMs(db: Db, uid: string, jobId: string): Promise<number | null> {
  const { getSafety, coverFresh } = await import("./safety.server");
  const { data: job } = await db.from("jobs").select("output_path,plan,finished_at").eq("id", jobId).eq("user_id", uid).maybeSingle();
  const v = await getSafety(db, uid, jobId);
  if (!coverFresh(v, job?.finished_at ?? null)) return null;
  const cover = v.cover;
  const plan = (job?.plan ?? {}) as { pack?: Record<string, unknown> };
  let dur = Number(plan.pack?.["duration"]);
  if (!(dur > 0) && job?.output_path) { // packages from before durations were stored: read it once from the MP4
    const { data: file } = await db.storage.from("outputs").download(job.output_path);
    const { inspectMp4 } = await import("@/lib/mp4-inspect");
    dur = file && file.size < 200 * 1048576 ? Number(inspectMp4(new Uint8Array(await file.arrayBuffer())).durationS) : NaN;
    if (dur > 0) await db.from("jobs").update({ plan: { ...plan, pack: { ...(plan.pack ?? {}), duration: dur } } as never }).eq("id", jobId).eq("user_id", uid);
  }
  const { thumbnailOffsetMs } = await import("@/lib/poster");
  return dur > 0 ? thumbnailOffsetMs(cover, dur) : null;
}

const CAPTION_PROMPT = `You write TikTok captions in Russian for short clips cut from live streams (games, reactions, banter).
Write ONE hook line (max 100 characters) that makes people watch to the end: tease the situation, never spoil the punchline, no false claims, no clickbait lies, at most one emoji, no hashtags in the hook.
Then 3-5 relevant hashtags about THIS clip only: its category/game (given below), the streamer, the topic. Never tag another game or a game you merely guess from the visuals (no #gta5 on a quiz, no #factorio on ROB RUN).
No swearing or obscene words anywhere (TikTok cuts reach), even if the streamer swears — describe it neutrally.
Return strict JSON {"hook": string, "hashtags": [string]}.`;

export async function makeCaption(db: Db, uid: string, pick: { src: string; monitor_id: string; reason: string | null; category: string | null }, hashtags: string): Promise<string> {
  const { data: mon } = await db.from("live_monitors").select("channel_title,input,stats").eq("id", pick.monitor_id).maybeSingle();
  const channel = mon?.channel_title ?? mon?.input ?? null;
  const { data: ca } = await db.from("clip_analysis").select("description,words").eq("job_id", pick.src).eq("user_id", uid).limit(1).maybeSingle();
  const words = Array.isArray(ca?.words) ? (ca!.words as { word?: string }[]).map((w) => w.word ?? "").join(" ").slice(0, 1500) : "";
  const { getCategories } = await import("./categorize.server");
  const cats = await getCategories(uid);
  const cat = cats.find((c) => c.id === pick.category);
  const { maskProfanity } = await import("@/lib/profanity");
  try {
    const { aiRespond } = await import("@/lib/providers/llm.server");
    const r = await aiRespond({ instructions: CAPTION_PROMPT, input: [{ role: "user", content: `Streamer: ${channel ?? "unknown"}\nClip category (the only game/topic to tag): ${cat?.name ?? "unknown"}\nWhy this moment was picked: ${pick.reason ?? "chat reaction spike"}\nVisual description: ${(ca?.description ?? "").slice(0, 1200)}\nSpeech: ${words || "unavailable"}` }] }, { task: "caption", json: true, maxTokens: 1500, userId: uid });
    const j = JSON.parse(r.output_text) as { hook?: string; hashtags?: unknown };
    const tags = foreignTagFilter(Array.isArray(j.hashtags) ? j.hashtags.map((t) => `#${String(t).replace(/^#/, "").replace(/\s+/g, "")}`) : [], cats, pick.category);
    if (j.hook) return composeCaption(maskProfanity(j.hook), channel, hashtags, tags.filter((t) => maskProfanity(t) === t));
  } catch { /* fall back to the recorded reason */ }
  return composeCaption(maskProfanity((pick.reason ?? "Момент со стрима").replace(/^речь:\s*/i, "")), channel, hashtags);
}

/** Drops AI hashtags that name one of the owner's OTHER categories (e.g. #gta6 on a Dota clip) or common game tags outside it. */
export function foreignTagFilter(tags: string[], cats: { id: string; name: string; aliases: string[]; twitch?: string | null }[], categoryId: string | null): string[] {
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const own = cats.find((c) => c.id === categoryId);
  const ownKeys = new Set(own ? [own.name, own.twitch ?? "", ...own.aliases].map(norm).filter(Boolean) : []);
  const foreign = new Set(cats.filter((c) => c.id !== categoryId).flatMap((c) => [c.name, c.twitch ?? "", ...c.aliases]).map(norm).filter((k) => k.length >= 3 && !ownKeys.has(k)));
  // Well-known game tag families the model likes to guess from visuals; allowed only for the clip's own game.
  const FAMILIES = [["gta", "гта", "grandtheftauto"], ["dota", "дота"], ["cs2", "кс2", "csgo", "ксго", "counterstrike", "контра"], ["factorio"], ["fortnite"], ["minecraft", "майнкрафт"],
    ["valorant", "валорант"], ["apex"], ["warzone"], ["rust", "раст"], ["pubg", "пабг"]];
  const ownFamily = (fam: string[]) => [...ownKeys].some((o) => fam.some((m) => o.startsWith(m)));
  // GTA VI account: GTA V / Online tags are a different game.
  const ownGta6 = [...ownKeys].some((o) => /^(gta|гта|grandtheftauto)(6|vi)/.test(o));
  return tags.filter((t) => {
    const k = norm(t);
    if (!k || ownKeys.has(k)) return true;
    if ([...foreign].some((f) => k === f || (f.length >= 4 && k.startsWith(f)))) return false;
    const fam = FAMILIES.find((f) => f.some((m) => k.startsWith(m)));
    if (!fam) return true;
    if (!ownFamily(fam)) return false;
    return !(ownGta6 && /^(gta|гта|grandtheftauto)(5|v(?!i)|online)/.test(k));
  });
}

/** Keep each account's pool ahead of its slots: queue the best fresh raw clips of its streamers for packaging. */
async function topUpPacks(db: Db, uid: string, s: AutopostSettings, deficits: Record<string, number>): Promise<number> {
  const today = localYmd(new Date());
  let done = s.packs_day === today ? s.packs_today ?? 0 : 0;
  const need = Object.entries(deficits).filter(([, n]) => n > 0);
  if (!need.length || done >= s.max_auto_packs_per_day) return 0;
  const { data: packs } = await db.from("provider_configs").select("settings").eq("user_id", uid).like("provider", "pack:%").limit(2000);
  const packedSrc = new Set((packs ?? []).map((p) => (p.settings as { src_job: string }).src_job));
  const since = new Date(Date.now() - FRESH_MS).toISOString();
  const { requestPack } = await import("./pack.server");
  let queued = 0;
  for (const [account, n] of need) {
    const rule = s.accounts[account]!;
    let hq = db.from("live_highlights").select("job_id,monitor_id,trigger,score,chatters,created_at").eq("user_id", uid).eq("status", "done").gte("created_at", since).not("job_id", "is", null).limit(300);
    if (rule.monitors.length) hq = hq.in("monitor_id", rule.monitors);
    const { data: rawAll } = await hq;
    const { data: gone } = await db.from("live_monitors").select("id").eq("user_id", uid).not("archived_at", "is", null);
    const archived = new Set((gone ?? []).map((m) => m.id as string));
    const raw = (rawAll ?? []).filter((r) => !archived.has(r.monitor_id as string));
    const ids = raw.map((r) => r.job_id as string);
    const { data: rawJobs } = ids.length ? await db.from("jobs").select("id,plan").in("id", ids) : { data: [] };
    const catOf = new Map((rawJobs ?? []).map((j) => [j.id, ((j.plan as { category?: { id?: string | null } | null } | null)?.category?.id) ?? null]));
    const { getRatings } = await import("./ratings.server");
    const rated = await getRatings(db, uid, ids);
    const { audience: loadAudience, streamerFactor } = await import("./audience.server");
    const aud = await loadAudience(db, uid).catch(() => null);
    const cands = (raw as RawCandidate[]).filter((c) => !packedSrc.has(c.job_id) && fitsAccount(rule, { category: catOf.get(c.job_id) ?? null, monitor_id: c.monitor_id }))
      .flatMap((c) => { const r = ratedRank(rankScore(c), rated.get(c.job_id)?.v); return r === null ? [] : [{ c, r: r * streamerFactor(aud, c.monitor_id) }]; })
      .sort((a, b) => b.r - a.r).slice(0, n + 1).map((x) => x.c);
    for (const c of cands) {
      if (done >= s.max_auto_packs_per_day) break;
      try { await requestPack(uid, c.job_id); packedSrc.add(c.job_id); done++; queued++; } catch { /* not packable (e.g. folder clip) */ }
    }
  }
  if (queued) { const cur = await getAutopost(uid); await saveAutopost(uid, { ...cur, packs_day: today, packs_today: done }); }
  return queued;
}
