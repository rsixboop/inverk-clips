// Content-safety gate for autoposting (owner rule 2026-11-29): no nudity in posted clips.
// Allowed: suggestive/erotic content with covered breasts/genitals (stripping in underwear, bikini, dancing).
// Blocked: exposed genitals, bare female breasts/nipples, fully nude people (real or in-game), sexual acts.
// Evidence: the 48-frame contact sheet the VPS agent (1.7+) renders from the finished package; older packages
// fall back to the 8 analysis frames of the source clip. Verdicts are cached in provider_configs "safety:<packed job>".
import { aiRespond } from "@/lib/providers/llm.server";
import { sheetPath } from "@/lib/pack-captions";
import { coverFresh, parseCover } from "@/lib/poster";

type Db = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
/** `cover`: 0-based contact-sheet tile picked as the clip cover in the same call (sheet only; null = no pick, absent = checked before covers existed). */
export type SafetyVerdict = { verdict: "ok" | "blocked" | "unknown"; reason: string; source: "sheet" | "frames" | "none"; at: string; cover?: number | null };

const KEY = "safety:";
const UNKNOWN_RETRY_MS = 60 * 60_000;

const PROMPT = `You are a strict content-safety checker for short videos cut from live streams (games, IRL, reactions) before they are posted to TikTok.
The image(s) are frames sampled across the WHOLE video (a contact sheet is a grid of frames in time order). Check EVERY frame, including small ones.
BLOCK if any frame shows: exposed genitals; bare female breasts or nipples; bare buttocks of a fully naked person; a fully naked person even if partly obscured or pixelated; sexual acts. This applies equally to real people and to video-game characters/cutscenes.
ALLOW: underwear, lingerie, bikini, swimwear, shirtless men, stripping or erotic dancing where breasts and genitals stay covered, suggestive poses, kissing.
If something looks like nudity but you are not sure, BLOCK.
Return strict JSON {"nudity": boolean, "frames": string, "reason": string} — frames = which frame(s) (row/column or time) if nudity, reason = short Russian explanation.`;

// Piggybacks on the same vision call (no extra cost): the best TikTok cover tile of the contact sheet.
const COVER = `
ALSO pick the best COVER frame for TikTok from the contact sheet: number the tiles 1-48 left→right, top→bottom. Choose the single most eye-catching, action-packed frame that shows the key event or the strongest facial reaction — sharp, not a transition, not a menu/loading screen, not a mostly black frame, and not a nudity frame. Add "cover": number to the JSON.`;

export function parseSafety(text: string): { nudity: boolean; reason: string; cover: number | null } | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { nudity?: unknown; reason?: unknown; frames?: unknown; cover?: unknown };
    if (typeof j.nudity !== "boolean") return null;
    const where = typeof j.frames === "string" && j.frames.trim() ? ` (${j.frames.trim().slice(0, 60)})` : "";
    return { nudity: j.nudity, reason: (typeof j.reason === "string" ? j.reason : "").slice(0, 200) + (j.nudity ? where : ""), cover: parseCover(j.cover) };
  } catch { return null; }
}

export { coverFresh } from "@/lib/poster";

export async function getSafety(db: Db, uid: string, packedJobId: string): Promise<SafetyVerdict | null> {
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", `${KEY}${packedJobId}`).maybeSingle();
  return (data?.settings as SafetyVerdict | null) ?? null;
}

/** Cached verdict, or one vision check now. Only "ok" may be posted; "unknown" is retried after an hour. */
async function ensureVisual(db: Db, uid: string, packed: { id: string; output_path: string | null; src: string }): Promise<SafetyVerdict> {
  const cached = await getSafety(db, uid, packed.id);
  // An "ok" sheet verdict without a cover for the CURRENT render (checked before covers existed, or the package was
  // re-rendered since — same job id, new sheet and timing) is checked once more, so the post gets a matching cover.
  let needsCover = false;
  if (cached?.verdict === "ok" && cached.source === "sheet") {
    const { data: j } = await db.from("jobs").select("finished_at").eq("id", packed.id).eq("user_id", uid).maybeSingle();
    needsCover = !coverFresh(cached, j?.finished_at ?? null);
  }
  if (cached && !needsCover && (cached.verdict !== "unknown" || Date.now() - Date.parse(cached.at) < UNKNOWN_RETRY_MS)) return cached;
  const save = async (v: SafetyVerdict) => {
    await db.from("provider_configs").upsert({ user_id: uid, provider: `${KEY}${packed.id}`, settings: v as never, updated_at: v.at }, { onConflict: "user_id,provider" });
    return v;
  };
  const at = new Date().toISOString();
  let images: { url: string; label: string }[] = []; let source: SafetyVerdict["source"] = "none";
  if (packed.output_path) {
    const { data: sheet } = await db.storage.from("outputs").createSignedUrl(sheetPath(packed.output_path), 900);
    if (sheet?.signedUrl) { images = [{ url: sheet.signedUrl, label: "contact sheet, 6 columns × 8 rows, left→right, top→bottom" }]; source = "sheet"; }
  }
  if (!images.length) {
    const { data: ca } = await db.from("clip_analysis").select("frames").eq("job_id", packed.src).eq("user_id", uid).limit(1).maybeSingle();
    const frames = Array.isArray(ca?.frames) ? (ca!.frames as { second?: number; jpeg?: string }[]).filter((f) => typeof f.jpeg === "string" && f.jpeg.startsWith("data:image/")) : [];
    if (frames.length) { images = frames.map((f) => ({ url: f.jpeg!, label: `${Number(f.second ?? 0).toFixed(1)} s` })); source = "frames"; }
  }
  if (!images.length) return save({ verdict: "unknown", reason: "нет кадров для проверки", source, at });
  try {
    const r = await aiRespond({
      instructions: source === "sheet" ? PROMPT + COVER : PROMPT,
      input: [{ role: "user", content: images.flatMap((i) => [{ type: "input_text" as const, text: i.label }, { type: "input_image" as const, image_url: i.url, detail: "high" }]) }],
    }, { task: "safety", json: true, maxTokens: 1200, userId: uid });
    const p = parseSafety(r.output_text);
    if (!p) return save({ verdict: "unknown", reason: "проверка не дала ответа", source, at });
    return save({ verdict: p.nudity ? "blocked" : "ok", reason: p.reason || (p.nudity ? "нагота" : ""), source, at, cover: source === "sheet" ? p.cover : null });
  } catch (e) {
    return save({ verdict: "unknown", reason: `проверка недоступна: ${(e as Error).message.slice(0, 120)}`, source, at });
  }
}

// Speech gate (owner 2026-11-30: TikTok muted two GTA posts for Community Guidelines — one was xQc swearing about
// race/ethnicity and calling people "Epstein"). The vision check cannot hear; this one reads the clip's transcript.
const SPEECH_PROMPT = `You check the spoken words of a short clip from a live stream before it is posted to TikTok. TikTok mutes or removes videos whose audio breaks its Community Guidelines.
BLOCK when the speech contains any of: slurs or insults about race, ethnicity, nationality, religion, gender or sexuality; mocking or debating someone's race/ethnicity/religion; accusing real people of crimes or pedophilia (e.g. calling someone an "Epstein" person); ANY sexual topic, even casual and non-explicit — sex, porn, strip clubs/strippers, prostitution, "music for sex", sexual body parts, sexual innuendo (TikTok muted clips that only discussed a strip-club business plan); GAMBLING and money scams — betting on esports/sports, casinos, slots, skin/case-opening sites, "проиграл все деньги на ставке", tricking a friend into a bad bet or taking someone's money as a joke (YouTube age-restricted such a clip); harassment or threats toward a real person; extremist, terrorist or Nazi references; promotion of drugs; self-harm; political or war propaganda; real threats or sustained bullying of a specific person.
ALLOW: ordinary game talk, jokes, game violence, and SWEARING of any amount — including friendly banter between players or with chat ("иди нах*й", "долб*ёб", "f*** you" said to a friend or teammate). TikTok does not mute ordinary profanity; it mutes hate, sexual content and accusations. Only block profanity when it is a slur about a protected group.
If unsure, BLOCK. Return strict JSON {"block": boolean, "reason": short Russian explanation naming the problem}.`;
export type SpeechVerdict = { verdict: "ok" | "blocked" | "unknown"; reason: string; at: string; rule?: number };
/** Bump when SPEECH_PROMPT gets stricter: cached "ok" verdicts of an older rule are checked again. */
const SPEECH_RULE = 3; // 3: gambling/betting/money scams (YouTube age restriction 2026-12-02)

async function ensureSpeech(db: Db, uid: string, src: string): Promise<SpeechVerdict> {
  const key = `speechsafe:${src}`;
  const { data: row } = await db.from("provider_configs").select("settings").eq("user_id", uid).eq("provider", key).maybeSingle();
  const cached = row?.settings as SpeechVerdict | undefined;
  const stale = cached?.verdict === "ok" && (cached.rule ?? 1) < SPEECH_RULE;
  if (cached && !stale && (cached.verdict !== "unknown" || Date.now() - Date.parse(cached.at) < UNKNOWN_RETRY_MS)) return cached;
  const save = async (v0: SpeechVerdict) => { const v = { ...v0, rule: SPEECH_RULE }; await db.from("provider_configs").upsert({ user_id: uid, provider: key, settings: v as never, updated_at: v.at }, { onConflict: "user_id,provider" }); return v; };
  const at = new Date().toISOString();
  const { data: ca } = await db.from("clip_analysis").select("words").eq("job_id", src).eq("user_id", uid).limit(1).maybeSingle();
  const text = (Array.isArray(ca?.words) ? (ca!.words as { word?: string }[]) : []).map((w) => String(w.word ?? "").trim()).filter(Boolean).join(" ").slice(0, 6000);
  if (text.split(/\s+/).length < 3) return save({ verdict: "ok", reason: "речи нет", at });
  try {
    const r = await aiRespond({ instructions: SPEECH_PROMPT, input: [{ role: "user", content: [{ type: "input_text" as const, text: `Transcript:\n${text}` }] }] }, { task: "safety", json: true, maxTokens: 400, userId: uid });
    const m = /\{[\s\S]*\}/.exec(r.output_text ?? "");
    const j = m ? JSON.parse(m[0]) as { block?: unknown; reason?: unknown } : null;
    if (!j || typeof j.block !== "boolean") return save({ verdict: "unknown", reason: "проверка речи не дала ответа", at });
    return save({ verdict: j.block ? "blocked" : "ok", reason: String(j.reason ?? "").slice(0, 200) || (j.block ? "речь нарушает правила TikTok" : ""), at });
  } catch (e) { return save({ verdict: "unknown", reason: `проверка речи недоступна: ${(e as Error).message.slice(0, 100)}`, at }); }
}

/** Visual check (nudity + cover) and speech check (Community Guidelines); only both "ok" may be posted. */
export async function ensureSafe(db: Db, uid: string, packed: { id: string; output_path: string | null; src: string }): Promise<SafetyVerdict> {
  const v = await ensureVisual(db, uid, packed);
  if (v.verdict !== "ok") return v;
  const sp = await ensureSpeech(db, uid, packed.src);
  if (sp.verdict === "ok") return v;
  return { ...v, verdict: sp.verdict, reason: sp.verdict === "blocked" ? `речь: ${sp.reason}` : sp.reason };
}
