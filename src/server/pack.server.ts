// Packaging stage: a ready live/folder clip → words (existing analysis or fal Whisper) → per-channel layout (webcam + game
// boxes from one frame, cached on the monitor) → render on the paired VPS (ffmpeg: webcam top, game bottom, burned
// word-by-word captions) → verified MP4 registered as a new finished clip (plan.packaged_from).
// State lives in provider_configs rows "pack:<src job id>" (no schema change); every write is a compare-and-set on
// updated_at so the cron drain and an open tab never both advance a row, and the paid Whisper submit has a barrier.
import { sheetPath } from "@/lib/pack-captions";
import { sanitizeStyleConfig, styleFor, type PackStyle } from "@/lib/pack-style";
import { maskProfanity } from "@/lib/profanity";
import { buildAss, titleLines, normalizeWords, boxFromVertical, validLayout, gameFocus, DEFAULT_STYLE, type Word, type PackLayout } from "@/lib/pack-captions";
import { agentSupportsPack, agentSupportsTrim } from "@/lib/vps-ops";
import { clampTrim, shiftWords, peakOffset, type Trim } from "@/lib/pack-trim";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
async function admin(): Promise<Db> { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

export const PACK_PREFIX = "pack:";
export type PackState = {
  src_job: string; state: "new" | "transcribe_submitting" | "transcribing" | "layout" | "render" | "rendering" | "verify" | "done" | "failed";
  attempt: number; words?: Word[] | undefined; words_source?: string | undefined; whisper_id?: string | undefined; whisper_at?: string | undefined;
  layout?: (PackLayout & { fx: number; source: string }) | undefined; src_kind?: "master" | "vertical" | undefined;
  cmd_id?: string | undefined; render_since?: string | undefined; out_path?: string | undefined; out_job?: string | undefined;
  note?: string | undefined; error?: string | undefined; result?: Record<string, unknown> | undefined;
  title?: string[] | undefined; badge?: string | undefined; trim?: Trim | undefined;
  /** What the package was rendered with: outdated packages are re-rendered before autoposting. */
  design?: number | undefined; style_at?: string | null | undefined; brand_font?: boolean | undefined;
};
/** Bump when the package look changes in code (overlays, crop, fonts): unposted packages are re-rendered. */
export const PACK_DESIGN_REV = 5; // 4: swear words masked; 5: smart start/end (dead first seconds cut)

/** True when a finished package predates the current design, the owner's last style save, or the brand font. */
export function packOutdated(s: Pick<PackState, "design" | "style_at" | "brand_font">, styleSavedAt: string | null, fontsNow: boolean): boolean {
  if ((s.design ?? 0) < PACK_DESIGN_REV) return true;
  if (styleSavedAt && (!s.style_at || Date.parse(s.style_at) < Date.parse(styleSavedAt))) return true;
  return fontsNow && s.brand_font === false;
}
type Row = { id: string; user_id: string; provider: string; settings: PackState; updated_at: string };

const ACTIVE: PackState["state"][] = ["new", "transcribe_submitting", "transcribing", "layout", "render", "rendering", "verify"];
const READY = ["succeeded", "completed"];
const LAYOUT_TTL_MS = 7 * 86_400_000, RENDER_TIMEOUT_MS = 30 * 60_000, AGENT_WAIT_MS = 60 * 60_000, SUBMIT_STUCK_MS = 10 * 60_000;
const MAX_OUT = 80 * 1024 * 1024;
const masterPath = (p: string) => p.replace(/\.mp4$/i, "") + ".master.mp4";

/** Owner action: (re)queue packaging of one ready clip. Finished/failed rows restart with a new attempt. */
export async function requestPack(uid: string, jobId: string) {
  const db = await admin();
  const { data: job } = await db.from("jobs").select("id,status,output_path,route,plan").eq("id", jobId).eq("user_id", uid).maybeSingle();
  if (!job?.output_path || !READY.includes(job.status)) throw new Error("Нужен готовый клип");
  if ((job.plan as { packaged_from?: string } | null)?.packaged_from) throw new Error("Это уже упакованный клип");
  // Folder candidates already have captions burned in locally; packaging is for live-stream highlights.
  const { data: hl } = await db.from("live_highlights").select("id").eq("job_id", jobId).eq("user_id", uid).limit(1).maybeSingle();
  if (!hl) throw new Error("Упаковка доступна для клипов из эфиров");
  const key = PACK_PREFIX + jobId;
  const { data: cur } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", key).maybeSingle();
  const prev = cur?.settings as PackState | undefined;
  if (prev && ACTIVE.includes(prev.state)) return prev;
  const next: PackState = { src_job: jobId, state: "new", attempt: (prev?.attempt ?? 0) + 1 };
  await db.from("provider_configs").upsert({ user_id: uid, provider: key, settings: next as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
  return next;
}

export async function listPacks(uid: string) {
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings,updated_at").eq("user_id", uid).like("provider", `${PACK_PREFIX}%`).limit(500);
  return (data ?? []).map((r) => { const s = r.settings as PackState; return { src_job: s.src_job, state: s.state, out_job: s.out_job, note: s.note, error: s.error, updated_at: r.updated_at }; });
}

/** Advance due packaging rows one step each, within a wall-clock budget. Safe to call from cron and from an open tab. */
export async function drainPacks(budgetMs = 20_000, onlyUser?: string) {
  const db = await admin(); const t0 = Date.now();
  let q = db.from("provider_configs").select("id,user_id,provider,settings,updated_at").like("provider", `${PACK_PREFIX}%`).in("settings->>state", ACTIVE).order("updated_at").limit(6);
  if (onlyUser) q = q.eq("user_id", onlyUser);
  const { data: rows } = await q;
  for (const r of (rows ?? []) as Row[]) {
    if (Date.now() - t0 > budgetMs) break;
    try { await step(db, r); }
    catch (e) { await save(db, r, { ...r.settings, state: "failed", error: (e as Error).message.slice(0, 300) }); }
  }
}

/** Compare-and-set on updated_at: returns false when another drain already moved this row. */
async function save(db: Db, r: Row, next: PackState): Promise<boolean> {
  const now = new Date().toISOString();
  const { data } = await db.from("provider_configs").update({ settings: next as never, updated_at: now }).eq("id", r.id).eq("updated_at", r.updated_at).select("updated_at").maybeSingle();
  if (data) { r.settings = next; r.updated_at = data.updated_at; return true; }
  return false;
}

async function step(db: Db, r: Row) {
  const s = r.settings; const uid = r.user_id;
  const { data: job } = await db.from("jobs").select("id,status,output_path,prompt,caption,plan,target_seconds").eq("id", s.src_job).eq("user_id", uid).maybeSingle();
  if (!job?.output_path || !READY.includes(job.status)) return save(db, r, { ...s, state: "failed", error: "Исходный клип недоступен" });

  if (s.state === "new") {
    const { data: ca } = await db.from("clip_analysis").select("words").eq("job_id", job.id).eq("user_id", uid).not("words", "is", null).limit(1).maybeSingle();
    const words = normalizeWords(ca?.words);
    if (words.length) return save(db, r, { ...s, state: "layout", words, words_source: "analysis" });
    const { falConfigured, falSubmit, FAL } = await import("@/lib/providers/fal");
    if (!falConfigured()) return save(db, r, { ...s, state: "layout", words: [], note: "без субтитров: нет FAL_KEY" });
    // Durable pre-submit barrier: a crash after this point never resubmits (paid) Whisper automatically.
    if (!(await save(db, r, { ...s, state: "transcribe_submitting", whisper_at: new Date().toISOString() }))) return;
    const { data: signed } = await db.storage.from("outputs").createSignedUrl(job.output_path, 3600);
    if (!signed) return save(db, r, { ...r.settings, state: "layout", words: [], note: "без субтитров: нет ссылки на клип" });
    const id = await falSubmit(FAL.whisper, { audio_url: signed.signedUrl, task: "transcribe", chunk_level: "word", diarize: false }); await (await import("@/lib/providers/llm.server")).chargeFal("whisper_clip", (await import("@/lib/providers/llm.server")).WHISPER_USD_PER_CALL, uid).catch(() => undefined);
    return save(db, r, { ...r.settings, state: "transcribing", whisper_id: id });
  }
  if (s.state === "transcribe_submitting") {
    if (Date.now() - Date.parse(s.whisper_at ?? r.updated_at) > SUBMIT_STUCK_MS) return save(db, r, { ...s, state: "layout", words: [], note: "без субтитров: исход распознавания неизвестен, повтор не отправлялся" });
    return;
  }
  if (s.state === "transcribing" && s.whisper_id) {
    const { falPoll, FAL } = await import("@/lib/providers/fal");
    try {
      const p = await falPoll(FAL.whisper, s.whisper_id);
      if (p.state !== "done") return;
      const words = normalizeWords(p.result["chunks"]);
      return save(db, r, { ...s, state: "layout", words, words_source: "whisper", note: words.length ? undefined : "речь не распознана — без субтитров" });
    } catch (e) { return save(db, r, { ...s, state: "layout", words: [], note: `без субтитров: ${(e as Error).message.slice(0, 120)}` }); }
  }
  if (s.state === "layout") {
    const layout = await resolveLayout(db, uid, job.id);
    const { data: listing } = await db.storage.from("outputs").list(job.output_path.split("/").slice(0, -1).join("/"), { search: masterPath(job.output_path).split("/").pop() });
    const src_kind = (listing ?? []).some((o) => masterPath(job.output_path!).endsWith(o.name)) ? "master" : "vertical";
    const overlay = await packOverlay(db, uid, job.id, s.words ?? []);
    const trim = await packTrim(db, uid, job.id, s.words ?? [], Number(job.target_seconds) || 0);
    return save(db, r, { ...s, state: "render", layout, src_kind, title: overlay.title, badge: overlay.badge, trim, render_since: new Date().toISOString() });
  }
  if (s.state === "render") {
    const { data: agent } = await db.from("vps_agents").select("id,agent_version,last_seen_at,info").eq("user_id", uid).is("revoked_at", null).order("paired_at", { ascending: false }).limit(1).maybeSingle();
    const info = (agent?.info ?? {}) as { ffmpeg?: boolean; libass?: boolean; fonts?: boolean };
    const online = agent?.last_seen_at && Date.now() - Date.parse(agent.last_seen_at) < 90_000;
    const blocker = !agent ? "нужен подключённый VPS" : !agentSupportsPack(agent.agent_version) ? "нужен агент VPS 1.5 — обновите его" : !online ? "VPS не на связи" : info.ffmpeg === false ? "на VPS нет ffmpeg: sudo apt-get install -y ffmpeg" : null;
    if (blocker) {
      if (Date.now() - Date.parse(s.render_since ?? r.updated_at) > AGENT_WAIT_MS) return save(db, r, { ...s, state: "failed", error: blocker });
      if (s.note !== `ждём: ${blocker}`) await save(db, r, { ...s, note: `ждём: ${blocker}` });
      return;
    }
    const L = s.layout ?? { cam: null, game: [0, 0, 1, 1], fx: 0.5, source: "default" };
    const words = s.words ?? [];
    const captions = words.length && info.libass !== false;
    // Layout (1080×1920): webcam 0–700 with the channel badge and a 2-line hook title on the seam; captions in the
    // lower game area above TikTok's bottom UI. Without a webcam: title above the square game, captions below it.
    const { style: st, updated_at: style_at } = await packStyleRow(db, uid, (job.plan as { category?: { id?: string | null } | null } | null)?.category?.id ?? null);
    // Smart start/end (agent 1.9+): captions are re-timed to the trimmed clip.
    const tr = s.trim && agentSupportsTrim(agent!.agent_version) && (s.trim.start > 0 || s.trim.end != null) ? s.trim : null;
    const clipWords = tr ? shiftWords(words, tr) : words;
    const clipEnd = (tr?.end ?? Number(job.target_seconds) + 5) - (tr?.start ?? 0);
    const ass = info.libass === false ? "" : packAss({ words: captions ? clipWords : [], cam: Boolean(L.cam), title: s.title, badge: s.badge, brandFont: info.fonts === true, style: st, clipEnd });
    const out_path = `${uid}/packed/${job.id}.mp4`;
    const src = s.src_kind === "master" ? masterPath(job.output_path) : job.output_path;
    const { data: down } = await db.storage.from("outputs").createSignedUrl(src, 7200);
    const { data: up } = await db.storage.from("outputs").createSignedUploadUrl(out_path, { upsert: true });
    const { data: sheetUp } = await db.storage.from("outputs").createSignedUploadUrl(sheetPath(out_path), { upsert: true });
    if (!down || !up) return save(db, r, { ...s, state: "failed", error: "Не удалось подписать ссылки хранилища" });
    const idem_key = `pack:${job.id}:${s.attempt}`;
    await db.from("vps_commands").upsert({ user_id: uid, agent_id: agent!.id, op: "pack.render", idem_key, args: {
      src_url: down.signedUrl, src_kind: s.src_kind ?? "vertical", cam: L.cam, game: L.game, game_fx: L.fx, ass, upload_url: up.signedUrl,
      ...(sheetUp ? { sheet_upload_url: sheetUp.signedUrl } : {}), // agent 1.7+ uploads a frame contact sheet (content-safety check)
      ...(tr ? { trim_start: tr.start, ...(tr.end != null ? { trim_dur: Math.round((tr.end - tr.start) * 10) / 10 } : {}) } : {}),
    } as never }, { onConflict: "user_id,idem_key", ignoreDuplicates: true });
    const { data: cmd } = await db.from("vps_commands").select("id").eq("user_id", uid).eq("idem_key", idem_key).single();
    return save(db, r, { ...s, state: "rendering", cmd_id: cmd?.id, out_path, render_since: new Date().toISOString(), design: PACK_DESIGN_REV, style_at, brand_font: info.fonts === true, note: captions ? undefined : (s.note ?? "без субтитров") });
  }
  if (s.state === "rendering" && s.cmd_id) {
    const { data: cmd } = await db.from("vps_commands").select("status,result,error").eq("id", s.cmd_id).maybeSingle();
    if (cmd?.status === "done") return save(db, r, { ...s, state: "verify", result: (cmd.result ?? {}) as Record<string, unknown> });
    if (cmd?.status === "failed") return save(db, r, { ...s, state: "failed", error: `рендер на VPS: ${cmd.error ?? "ошибка"}` });
    if (Date.now() - Date.parse(s.render_since ?? r.updated_at) > RENDER_TIMEOUT_MS) return save(db, r, { ...s, state: "failed", error: "рендер на VPS не завершился за 30 минут" });
    return;
  }
  if (s.state === "verify" && s.out_path) {
    const { data: file } = await db.storage.from("outputs").download(s.out_path);
    if (!file || file.size > MAX_OUT) return save(db, r, { ...s, state: "failed", error: "готовый файл не найден или слишком большой" });
    const { inspectMp4 } = await import("@/lib/mp4-inspect");
    let info; try { info = inspectMp4(new Uint8Array(await file.arrayBuffer())); } catch (e) { return save(db, r, { ...s, state: "failed", error: `неверный MP4: ${(e as Error).message}` }); }
    if (!info.video || info.video.width !== 1080 || info.video.height !== 1920) return save(db, r, { ...s, state: "failed", error: "MP4 не 1080×1920" });
    const plan = (job.plan ?? {}) as { title?: string; live?: unknown; category?: unknown };
    const { data: out } = await db.from("jobs").upsert({
      user_id: uid, idempotency_key: `pack:${job.id}`, mode: "link", route: "live", audio_mode: "original", status: "completed", stage: "done",
      prompt: `Упаковка · ${job.prompt}`.slice(0, 2000), caption: job.caption, target_seconds: job.target_seconds,
      output_path: s.out_path, output_mime: "video/mp4", output_bytes: file.size, finished_at: new Date().toISOString(), workflow_version: 2,
      plan: { title: plan.title ?? "Клип", live: plan.live ?? null, category: plan.category ?? null, packaged_from: job.id, pack: { layout: s.layout, src_kind: s.src_kind, captions: (s.words ?? []).length, attempt: s.attempt, render: s.result, duration: info.durationS ?? null } } as never,
    }, { onConflict: "user_id,idempotency_key" }).select("id").single();
    return save(db, r, { ...s, state: "done", out_job: out?.id, words: undefined });
  }
}

const LAYOUT_PROMPT = `This is one frame of a vertical clip made from a live stream: the original 16:9 stream picture is a horizontal band in the middle; above and below it is a blurred copy (ignore the blur).
Inside the band find:
1. "webcam": the streamer's camera inset (a real person's face/upper body overlay). null if there is no camera inset, or if the camera fills the whole picture.
2. "game": the main gameplay/content area, excluding chat boxes, donation/alert widgets, the webcam inset and side panels.
Return strict JSON {"webcam": [ymin, xmin, ymax, xmax] | null, "game": [ymin, xmin, ymax, xmax], "confidence": 0..1} with integer coordinates 0..1000 relative to the WHOLE image.`;

/** Per-channel, per-category layout, detected once from a real frame and cached on the monitor for a week. */
async function resolveLayout(db: Db, uid: string, jobId: string): Promise<PackLayout & { fx: number; source: string }> {
  const fallback = { cam: null, game: [0, 0, 1, 1] as PackLayout["game"], fx: 0.5, source: "default" };
  const { data: h } = await db.from("live_highlights").select("monitor_id").eq("job_id", jobId).eq("user_id", uid).limit(1).maybeSingle();
  const { data: mon } = h ? await db.from("live_monitors").select("id,stats").eq("id", h.monitor_id).maybeSingle() : { data: null };
  // A streamer's screen differs per category (full-screen camera while chatting vs webcam inset over a game),
  // so the cached layout is per (channel, clip category).
  const { data: jobRow } = await db.from("jobs").select("plan").eq("id", jobId).eq("user_id", uid).maybeSingle();
  const catKey = ((jobRow?.plan as { category?: { id?: string | null } | null } | null)?.category?.id) ?? "_";
  type Cached = { cam: PackLayout["cam"]; game: PackLayout["game"]; at: string };
  const stats = (mon?.stats ?? {}) as { layouts?: Record<string, Cached> };
  const hit = stats.layouts?.[catKey];
  if (hit && Date.now() - Date.parse(hit.at) < LAYOUT_TTL_MS)
    return { cam: hit.cam, game: hit.game, fx: gameFocus(hit.cam, hit.game), source: "channel" };
  const { data: ca } = await db.from("clip_analysis").select("frames").eq("job_id", jobId).eq("user_id", uid).not("frames", "is", null).limit(1).maybeSingle();
  const frames = (ca?.frames ?? []) as { jpeg?: string }[];
  const frame = frames[Math.floor(frames.length / 2)]?.jpeg;
  if (!frame) return fallback;
  try {
    const { aiRespond } = await import("@/lib/providers/llm.server");
    const r = await aiRespond({ instructions: LAYOUT_PROMPT, input: [{ role: "user", content: [{ type: "input_text", text: "Locate the webcam and game areas." }, { type: "input_image", image_url: frame, detail: "high" }] }] }, { task: "layout", json: true, maxTokens: 400, userId: uid });
    const j = JSON.parse(r.output_text) as { webcam?: unknown; game?: unknown };
    const L = validLayout(boxFromVertical(j.webcam), boxFromVertical(j.game));
    if (mon) {
      // Re-read stats right before writing: the live worker updates other keys of the same column.
      const { data: fresh } = await db.from("live_monitors").select("stats").eq("id", mon.id).maybeSingle();
      const cur = (fresh?.stats ?? mon.stats ?? {}) as { layouts?: Record<string, Cached> };
      await db.from("live_monitors").update({ stats: { ...cur, layouts: { ...(cur.layouts ?? {}), [catKey]: { ...L, at: new Date().toISOString() } } } as never }).eq("id", mon.id);
    }
    return { ...L, fx: gameFocus(L.cam, L.game), source: "detected" };
  } catch { return fallback; }
}

/**
 * Overlay text for a package: a short hook title (AI, from the judge's reason + transcript; none on failure — a clip
 * without a title is better than a wrong one) and the streamer credit badge ("twitch.tv/<login>").
 */
async function packOverlay(db: Db, uid: string, jobId: string, words: Word[]): Promise<{ title: string[]; badge: string | undefined }> {
  const { data: h } = await db.from("live_highlights").select("monitor_id,reason").eq("job_id", jobId).eq("user_id", uid).limit(1).maybeSingle();
  const { data: mon } = h?.monitor_id ? await db.from("live_monitors").select("platform,input,channel_title").eq("id", h.monitor_id).maybeSingle() : { data: null };
  const login = mon?.platform === "twitch" ? (/twitch\.tv\/([A-Za-z0-9_]{2,40})/i.exec(String(mon.input ?? ""))?.[1] ?? mon.channel_title ?? null) : null;
  const badge = login ? `twitch.tv/${String(login).toLowerCase()}` : undefined;
  const transcript = words.map((w) => w.word).join(" ").slice(0, 1200);
  const reason = String(h?.reason ?? "").replace(/^(речь|чат|событие):\s*/i, "").slice(0, 300);
  if (!transcript && !reason) return { title: [], badge };
  try {
    const { aiRespond } = await import("@/lib/providers/llm.server");
    const r = await aiRespond({
      instructions: "You write the on-screen hook title for a TikTok clip cut from a Russian-speaking live stream. 2 short lines, max 22 characters each, Russian, punchy and concrete like a TikTok headline (e.g. \"УШЁЛ КРАСИВО\" / \"ВЫВЕЗ ВСЕ БАБКИ\"). Say what happens or the punchline; no clickbait lies, no emojis, no hashtags, no streamer name. No swearing or obscene words even if the streamer swears (TikTok cuts reach) — say it neutrally (\"ПОСЛАЛ ТИММЕЙТА\", not the swear). Return strict JSON {\"line1\": string, \"line2\": string}.",
      input: [{ role: "user", content: [{ type: "input_text", text: `Момент: ${reason || "—"}\nРечь: ${transcript || "—"}` }] }],
    }, { task: "caption", json: true, maxTokens: 1500, userId: uid });
    const m = /\{[\s\S]*\}/.exec(r.output_text ?? "");
    const j = m ? JSON.parse(m[0]) as { line1?: unknown; line2?: unknown } : {};
    const { maskProfanity } = await import("@/lib/profanity");
    return { title: titleLines([j.line1, j.line2].filter(Boolean)).map(maskProfanity), badge };
  } catch { return { title: [], badge }; }
}

/** The owner's style for a clip category (Оформление page), default look when none is saved, + when it was saved. */
export async function packStyleRow(db: Db, uid: string, categoryId: string | null): Promise<{ style: PackStyle; updated_at: string | null }> {
  const { data } = await db.from("provider_configs").select("settings,updated_at").eq("user_id", uid).eq("provider", "pack_style").maybeSingle();
  return { style: styleFor(sanitizeStyleConfig(data?.settings), categoryId), updated_at: data?.updated_at ?? null };
}

/**
 * Overlay ASS for a package. Webcam layout: positions from the style. No webcam (blurred bg + square game at
 * y 420–1500): title/badge above the square, captions below it — fixed, only colours/sizes follow the style.
 */
export function packAss(a: { words: Word[]; cam: boolean; title?: string[] | undefined; badge?: string | undefined; brandFont: boolean; style: PackStyle; clipEnd: number }): string {
  const st = a.style;
  const title = a.title?.map(maskProfanity);
  const extras = a.cam
    ? { title, titleY: st.title.y, badge: a.badge, badgeY: st.badge.y, brandFont: a.brandFont, style: st }
    : { title, titleY: 190, badge: a.badge, badgeY: 320, brandFont: a.brandFont, style: st };
  const hasOverlay = Boolean((st.title.show && title?.length) || (st.badge.show && a.badge));
  const hasCaps = st.captions.show && a.words.length > 0;
  if (!hasOverlay && !hasCaps) return "";
  // Burned-in speech: swear words keep their first/last letter, the rest is starred (TikTok reads on-screen text).
  const words = hasCaps ? a.words.map((w) => ({ ...w, word: maskProfanity(w.word) })) : [];
  return buildAss(words, { ...DEFAULT_STYLE, y: a.cam ? st.captions.y : 1560, fontSize: st.captions.size, maxWords: st.captions.maxWords }, a.clipEnd, extras);
}

const TRIM_PROMPT = `You edit short vertical clips cut from Russian-speaking live streams for TikTok. Viewers decide in the first 1–2 seconds whether to stay, so the clip must open where things start happening — but a viewer must still understand the payoff.
You get the timestamped transcript (seconds from the clip start), the clip length and the moment the chat reacted hardest ("peak").
Choose:
- start: the second where the setup that leads to the payoff begins. Skip greetings, filler, reading chat/donations and dead air before it. If the opening already matters, return 0.
- end: shortly after the reaction/payoff finishes (a laugh, a punchline, the reaction to it). Return null to keep the original ending.
Keep at least 12 s. Never start later than 3 s before the peak. When unsure, trim less.
Return strict JSON {"start": number, "end": number | null, "why": short Russian reason}.`;

/** Smart start/end for a package: AI proposal for chat/event clips (one cheap text call), safety rules always. */
async function packTrim(db: Db, uid: string, jobId: string, words: Word[], duration: number): Promise<Trim | undefined> {
  if (!duration) return undefined;
  const { data: h } = await db.from("live_highlights").select("trigger,start_at,peak_at,reason").eq("job_id", jobId).eq("user_id", uid).limit(1).maybeSingle();
  if (!h) return undefined;
  const peak = peakOffset(h as { trigger?: string | null; start_at: string; peak_at?: string | null });
  let proposed: { start?: number | null; end?: number | null } | null = null;
  // Speech clips are already cut setup→payoff by the judge: only dead air is removed (no AI call).
  if (h.trigger !== "speech" && words.length >= 4) {
    try {
      const { aiRespond } = await import("@/lib/providers/llm.server");
      const lines: string[] = []; let cur = ""; let t0 = 0;
      for (const w of words) { if (!cur) t0 = w.start; cur += (cur ? " " : "") + w.word; if (cur.length > 60) { lines.push(`[${t0.toFixed(1)}] ${cur}`); cur = ""; } }
      if (cur) lines.push(`[${t0.toFixed(1)}] ${cur}`);
      const r = await aiRespond({ instructions: TRIM_PROMPT, input: [{ role: "user", content: [{ type: "input_text",
        text: `Clip length: ${duration.toFixed(1)} s\nPeak: ${peak != null ? peak.toFixed(1) + " s" : "unknown"}\nWhy it was picked: ${String(h.reason ?? "").slice(0, 200)}\nTranscript:\n${lines.join("\n").slice(0, 5000)}` }] }] },
        { task: "caption", json: true, maxTokens: 1200, userId: uid });
      const j = JSON.parse(/\{[\s\S]*\}/.exec(r.output_text ?? "")?.[0] ?? "{}") as { start?: unknown; end?: unknown };
      proposed = { start: Number.isFinite(Number(j.start)) ? Number(j.start) : null, end: j.end == null || !Number.isFinite(Number(j.end)) ? null : Number(j.end) };
    } catch { proposed = null; }
  } else if (h.trigger !== "speech" && peak != null) {
    proposed = { start: peak - 15 }; // no speech to read: keep 15 s of run-up before the chat peak
  }
  return clampTrim({ proposed, peak, duration, words });
}
