// Visual game check: one real recent stream frame → vision model → stored, timestamped scene.
import { MOMENT_RUBRIC, normalizeMoment } from "@/lib/moment";
import { detectSwitch, normalizeScene, SCENE_INTERVAL_MS, TWITCH_SCENE_INTERVAL_MS, type Scene } from "@/lib/live-scene";
type Admin = (typeof import("@/integrations/supabase/client.server"))["supabaseAdmin"];
export const MAX_FRAME_BYTES = 400_000;

export async function classifyFrame(jpegBase64: string): Promise<Scene> {
  const { aiRespond } = await import("@/lib/providers/llm.server");
  const r: any = await aiRespond({ model: "openai/gpt-6-astra",
    instructions: "You classify one frame of a live stream. Judge ONLY from visible pixels (HUD, art style, UI, menus, webcam); never infer from titles. Return strict JSON {\"game\": string|null, \"activity\": \"gameplay\"|\"menu\"|\"chatting\"|\"unknown\", \"confidence\": 0..1, \"note\": short visual evidence}. game=null when not confidently identifiable. chatting = streamer/webcam/talking screen without active play. menu = pause, map, inventory, loading, lobby or settings.",
    input: [{ role: "user", content: [{ type: "input_text", text: "Classify this frame." }, { type: "input_image", image_url: `data:image/jpeg;base64,${jpegBase64}`, detail: "low" }] }] } as any, { task: "scene" });
  let out: string | undefined = r?.output_text;
  if (!out) for (const o of r?.output ?? []) for (const x of o?.content ?? []) if (x?.type === "output_text") out = x.text;
  const m = out?.match(/\{[\s\S]*\}/); if (!m) throw new Error("vision: no JSON");
  return normalizeScene(JSON.parse(m[0]));
}

/** Store a scene for a monitor; rate-limited per monitor so sampling never floods vision calls. */
export async function recordScene(db: Admin, userId: string, monitorId: string, frameAt: Date, jpegBase64: string | null, unavailableReason?: string) {
  const { data: mon } = await db.from("live_monitors").select("id,stats,platform").eq("id", monitorId).eq("user_id", userId).maybeSingle();
  if (!mon) return { error: "monitor not found" };
  const stats: any = mon.stats ?? {};
  // Twitch reports the stream's game itself (free Helix poll), so the paid scene log there only tracks activity: every 5 min.
  const every = mon.platform === "twitch" ? TWITCH_SCENE_INTERVAL_MS : SCENE_INTERVAL_MS;
  if (jpegBase64 && stats.scene_at && Date.now() - Date.parse(stats.scene_at) < every - 5000) return { skipped: "rate" };
  let s: Scene;
  if (!jpegBase64) s = { game: null, activity: "unavailable", confidence: 0, note: unavailableReason ?? "кадр недоступен" };
  else { try { s = await classifyFrame(jpegBase64); } catch (e) { s = { game: null, activity: "unavailable", confidence: 0, note: `vision: ${(e as Error).message.slice(0, 120)}` }; } }
  const switched = detectSwitch(stats.last_game, s);
  await db.from("live_scene_checks").upsert({ monitor_id: monitorId, user_id: userId, frame_at: frameAt.toISOString(), game: s.game, activity: s.activity, confidence: s.confidence, note: s.note ?? null, switched_from: switched }, { onConflict: "monitor_id,frame_at" });
  await db.from("live_monitors").update({ stats: { ...stats, scene_at: new Date().toISOString(), scene: { ...s, frame_at: frameAt.toISOString() }, ...(s.game ? { last_game: s.game } : {}) } }).eq("id", monitorId);
  return { scene: s, switched_from: switched };
}

/** Successive buffered frames (oldest→newest) → is this a meaningful story beat / novel interaction, or routine? */
export async function classifyEvent(frames: string[]) {
  const { normalizeEvent } = await import("@/lib/live-events");
  const { aiRespond } = await import("@/lib/providers/llm.server");
  const r: any = await aiRespond({ model: "openai/gpt-6-astra",
    instructions: "You see successive frames (oldest first, ~5 s apart) from a live game stream. Decide from visible pixels only whether they show a meaningful gameplay EVENT worth a short clip: story_beat (cutscene, mission start/finish, dramatic plot moment, death/defeat/win) or novel_interaction (entering a new place and interacting with an NPC/object, a fight, a deal, a stunt, a surprising encounter). routine = ordinary driving/walking/travel, menus, map, inventory, loading, idle, streamer just chatting, repetitive farming. none = nothing identifiable. Be conservative. Return strict JSON {\"kind\": \"story_beat\"|\"novel_interaction\"|\"routine\"|\"none\", \"label\": short concrete description (who/where/what), \"confidence\": 0..1, \"setup\": what leads in, \"payoff\": what happens}.",
    input: [{ role: "user", content: [{ type: "input_text", text: "Frames in time order:" }, ...frames.map((f) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${f}`, detail: "low" }))] }] } as any, { task: "event" });
  let out: string | undefined = r?.output_text;
  if (!out) for (const o of r?.output ?? []) for (const x of o?.content ?? []) if (x?.type === "output_text") out = x.text;
  const m = out?.match(/\{[\s\S]*\}/); if (!m) throw new Error("vision: no JSON");
  return normalizeEvent(JSON.parse(m[0]));
}

/** Speech judge: stitched dialogue lines from the rolling buffer → is there a clip-worthy spoken moment? */
export async function judgeDialogue(lines: { t: number; text: string }[], taste = "") {
  const { normalizeSpeechJudge } = await import("@/lib/speech-judge");
  const { aiRespond } = await import("@/lib/providers/llm.server");
  const transcript = lines.map((l) => `[${l.t.toFixed(1)}] ${l.text}`).join("\n").slice(0, 6000);
  const r: any = await aiRespond({ model: "openai/gpt-6-astra",
    instructions: "You read a timestamped transcript (seconds) of a live stream, Russian or English, streamer and possibly game dialogue mixed. Find the single best moment for a short vertical clip: a funny exchange, a strong reaction to something surprising, a conflict, a punchline, a dramatic story beat. Routine commentary, reading chat, greetings, ads/donation reading, silence and filler are not moments. Pick the tightest span from setup (what triggers it) to reaction/payoff, 8-60 s.\n" + MOMENT_RUBRIC + "\nYou only hear speech, so judge whether the WORDS alone make it land. Return strict JSON {\"keep\": boolean (true only for 8+), \"score\": 1..10, \"start\": seconds, \"end\": seconds, \"reason\": short concrete reason in Russian, \"setup\": short, \"payoff\": short}." + taste,
    input: [{ role: "user", content: [{ type: "input_text", text: transcript }] }] } as any, { task: "dialogue" });
  let out: string | undefined = r?.output_text;
  if (!out) for (const o of r?.output ?? []) for (const x of o?.content ?? []) if (x?.type === "output_text") out = x.text;
  const m = out?.match(/\{[\s\S]*\}/); if (!m) throw new Error("judge: no JSON");
  return normalizeSpeechJudge(JSON.parse(m[0]), lines);
}

/** Chat-spike moment judge: buildup / action / reaction frames + what chat wrote + any transcript → one rubric verdict.
 *  Replaces three single-frame scene calls with one call, and also returns the per-frame scenes the recorder's decide() uses. */
export async function judgeMoment(frames: string[], ctx: { chat: string; lines: { t: number; text: string }[]; game: string | null; taste: string }) {
  const { aiRespond } = await import("@/lib/providers/llm.server");
  const transcript = ctx.lines.map((l) => `[${l.t.toFixed(1)}] ${l.text}`).join("\n").slice(0, 3000);
  const text = [`Stream category: ${ctx.game ?? "unknown"}.`, ctx.chat ? `Chat at the spike (what viewers typed): ${ctx.chat.replace(/^чат: /, "")}` : "Chat text: not available.",
    transcript ? `Streamer speech around the moment (seconds from clip start):\n${transcript}` : "Speech: not available.", `Frames in time order: 1 = buildup (~6 s before the spike), 2 = the spike, 3 = reaction (~6 s after).`].join("\n");
  const r: any = await aiRespond({ model: "openai/gpt-6-astra",
    instructions: "Chat suddenly spiked during a live stream. Decide whether the ~35 s around it is a real clip-worthy moment, using the frames (visible pixels only), the chat text (laughter/shock/hype vs. spam, a poll, a giveaway or a raid) and the speech.\n" + MOMENT_RUBRIC + "\nReturn strict JSON {\"rating\": 1..10, \"reason\": short concrete Russian description of what happens (who/what/why it is funny or not), \"frames\": [{\"game\": string|null, \"activity\": \"gameplay\"|\"menu\"|\"chatting\"|\"unknown\", \"confidence\": 0..1}] one entry per frame in order}." + ctx.taste,
    input: [{ role: "user", content: [{ type: "input_text", text }, ...frames.map((f) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${f}`, detail: "low" }))] }] } as any, { task: "moment" });
  let out: string | undefined = r?.output_text;
  if (!out) for (const o of r?.output ?? []) for (const x of o?.content ?? []) if (x?.type === "output_text") out = x.text;
  const m = out?.match(/\{[\s\S]*\}/); if (!m) throw new Error("moment: no JSON");
  return normalizeMoment(JSON.parse(m[0]), frames.length);
}
