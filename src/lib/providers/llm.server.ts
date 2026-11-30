// Text + vision model calls through fal.ai's OpenRouter router (OpenAI-compatible chat completions, billed to FAL_KEY).
// Accepts the request shape the app used with Lovable AI's generateResponse (instructions + input_text/input_image),
// so call sites only swap the import. Every call passes a daily spend cap stored in provider_configs (provider "ai").
// Docs: https://fal.ai/models/openrouter/router/vision · https://fal.ai/docs/model-api-reference/vision-api/openrouter-router
import { ProviderError, providerFetch } from "./http";

export const FAL_LLM_URL = "https://fal.run/openrouter/router/openai/v1/chat/completions";

export type AiTask = "scene" | "event" | "dialogue" | "describe" | "plan" | "news" | "translate" | "benchmark" | "layout" | "caption" | "category" | "safety" | "moment" | "whisper_live" | "whisper_clip";
const VISION_TASKS: AiTask[] = ["scene", "event", "describe", "layout", "category", "safety", "moment"];

/** OpenRouter list prices, USD per 1M tokens [input, output]; used only when the response carries no cost. */
export const MODEL_PRICES: Record<string, [number, number]> = {
  "google/gemini-2.5-flash-lite": [0.1, 0.4],
  "google/gemini-3.1-flash-lite": [0.25, 1.5],
  "google/gemini-2.5-flash": [0.3, 2.5],
  "google/gemini-3-flash-preview": [0.5, 3],
};
export const MODEL_CHOICES = Object.keys(MODEL_PRICES);
export const AI_DEFAULTS = { vision_model: "google/gemini-3.1-flash-lite", text_model: "google/gemini-3-flash-preview", daily_cap_usd: 2 };

export type AiDay = { day: string; spent_usd: number; calls: number; by_task?: Record<string, { calls: number; usd: number }> };
export type AiSettings = typeof AI_DEFAULTS & { day?: string; spent_usd?: number; calls?: number; by_task?: Record<string, { calls: number; usd: number }>; prev?: { day?: string; spent_usd?: number; calls?: number }; history?: AiDay[] };
type Part = { type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail?: string };
export type ResponsesLikeRequest = {
  model?: string; instructions?: string;
  input: { role: string; content: string | Part[] }[];
  text?: { format?: { type?: string } };
};
export type AiResult = { output_text: string; model: string; cost_usd: number; input_tokens: number; output_tokens: number; ms: number };

const today = () => new Date().toISOString().slice(0, 10); // UTC day

async function admin() { return (await import("@/integrations/supabase/client.server")).supabaseAdmin; }

/** Single-owner app: the budget row belongs to the owner; resolved once per isolate. */
let ownerCache: string | null = null;
async function ownerId(hint?: string): Promise<string | null> {
  if (hint) return hint;
  if (ownerCache) return ownerCache;
  const db = await admin();
  const row = (await db.from("provider_configs").select("user_id").eq("provider", "ai").limit(1).maybeSingle()).data
    ?? (await db.from("live_monitors").select("user_id").limit(1).maybeSingle()).data
    ?? (await db.from("jobs").select("user_id").limit(1).maybeSingle()).data;
  ownerCache = row?.user_id ?? null;
  return ownerCache;
}

export async function getAiSettings(userId?: string): Promise<{ owner: string | null; s: AiSettings }> {
  const owner = await ownerId(userId);
  if (!owner) return { owner, s: { ...AI_DEFAULTS } };
  const db = await admin();
  const { data } = await db.from("provider_configs").select("settings").eq("user_id", owner).eq("provider", "ai").maybeSingle();
  const s = { ...AI_DEFAULTS, ...((data?.settings ?? {}) as Partial<AiSettings>) } as AiSettings;
  // New day: keep yesterday's totals for the owner's morning digest.
  // Closed days go to a 60-day history for the analytics page.
  if (s.day !== today()) Object.assign(s, {
    prev: s.day ? { day: s.day, spent_usd: s.spent_usd ?? 0, calls: s.calls ?? 0 } : (s as { prev?: unknown }).prev,
    history: s.day ? [...(s.history ?? []).filter((h) => h.day !== s.day), { day: s.day, spent_usd: s.spent_usd ?? 0, calls: s.calls ?? 0, by_task: s.by_task ?? {} }].slice(-60) : s.history,
    day: today(), spent_usd: 0, calls: 0, by_task: {},
  });
  return { owner, s };
}

export async function saveAiSettings(owner: string, s: AiSettings) {
  const db = await admin();
  await db.from("provider_configs").upsert({ user_id: owner, provider: "ai", settings: s as never, updated_at: new Date().toISOString() }, { onConflict: "user_id,provider" });
}

export function estimateCost(model: string, inTok: number, outTok: number) {
  const [i, o] = MODEL_PRICES[model] ?? [1, 5]; // unknown model: conservative
  return (inTok * i + outTok * o) / 1e6;
}

function toMessages(req: ResponsesLikeRequest) {
  const msgs: { role: string; content: unknown }[] = [];
  if (req.instructions) msgs.push({ role: "system", content: req.instructions });
  for (const m of req.input) {
    if (typeof m.content === "string") { msgs.push({ role: m.role, content: m.content }); continue; }
    msgs.push({ role: m.role, content: m.content.map((p) => p.type === "input_text"
      ? { type: "text", text: p.text }
      : { type: "image_url", image_url: { url: p.image_url, ...(p.detail ? { detail: p.detail } : {}) } }) });
  }
  return msgs;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("");
  return "";
}

/** Strip ```json fences so strict JSON.parse callers keep working with models that wrap JSON. */
export function unfence(s: string) {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1]! : s.trim();
}

/**
 * Drop-in for generateResponse: returns { output_text } plus model/cost/tokens.
 * opts.model overrides the task default; opts.budget="none" skips the daily cap (benchmark has its own ledger).
 */
export async function aiRespond(req: ResponsesLikeRequest, opts: { task: AiTask; userId?: string | undefined; model?: string | undefined; json?: boolean | undefined; budget?: "daily" | "none" | undefined; maxTokens?: number | undefined }): Promise<AiResult> {
  const key = process.env["FAL_KEY"];
  if (!key) throw new ProviderError("ИИ-анализ: не подключено (нужен FAL_KEY)", 0, false);
  const { owner, s } = await getAiSettings(opts.userId);
  const model = opts.model ?? (VISION_TASKS.includes(opts.task) ? s.vision_model : s.text_model);
  if (opts.budget !== "none" && (s.spent_usd ?? 0) >= s.daily_cap_usd)
    throw new ProviderError(`ИИ-анализ: суточный лимит $${s.daily_cap_usd.toFixed(2)} исчерпан. Изменить: Настройки → ИИ-анализ.`, 0, false);

  const json = opts.json ?? req.text?.format?.type === "json_object";
  const body: Record<string, unknown> = {
    model, messages: toMessages(req), temperature: 0.2, max_tokens: opts.maxTokens ?? 2048,
    usage: { include: true },
    reasoning: { effort: "low" }, // thinking tokens count toward max_tokens and cost; these tasks need little of it
    ...(json ? { response_format: { type: "json_object" } } : {}),
  };
  const t0 = Date.now();
  const r = await providerFetch("fal.ai LLM", FAL_LLM_URL, { method: "POST", headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, 90_000);
  const ms = Date.now() - t0;
  const raw = textOf(r?.choices?.[0]?.message?.content);
  const inTok = Number(r?.usage?.prompt_tokens ?? 0), outTok = Number(r?.usage?.completion_tokens ?? 0);
  const cost = typeof r?.usage?.cost === "number" ? r.usage.cost : estimateCost(model, inTok, outTok);

  if (opts.budget !== "none" && owner) {
    // Re-read before writing so concurrent calls only lose a few cents of accounting, never the cap itself.
    const cur = (await getAiSettings(owner)).s;
    const bt = { ...(cur.by_task ?? {}) }; const t = bt[opts.task] ?? { calls: 0, usd: 0 };
    bt[opts.task] = { calls: t.calls + 1, usd: t.usd + cost };
    await saveAiSettings(owner, { ...cur, spent_usd: (cur.spent_usd ?? 0) + cost, calls: (cur.calls ?? 0) + 1, by_task: bt });
  }
  if (!raw) throw new ProviderError(`ИИ-анализ: пустой ответ модели ${model}`, 0, false);
  return { output_text: json ? unfence(raw) : raw, model, cost_usd: cost, input_tokens: inTok, output_tokens: outTok, ms };
}

/**
 * fal Whisper has no usage in its response; it is charged at a measured flat rate per request (owner's fal dashboard,
 * 2026-11-29: $7.82 / 2 466 requests ≈ $0.0032), so the daily cap covers ALL fal spend, not only LLM calls.
 */
export const WHISPER_USD_PER_CALL = 0.0032;
/** fal Wizper (Whisper v3 large, fal-optimised, same WER): ≈ $0.50 per 1000 audio minutes (Artificial Analysis,
 *  2026-11) — the live 60 s speech chunks use it; estimated with headroom per call. */
export const WIZPER_USD_PER_CALL = 0.0006;
export async function chargeFal(task: AiTask, usd: number, userId?: string): Promise<void> {
  const { owner } = await getAiSettings(userId);
  if (!owner) return;
  const cur = (await getAiSettings(owner)).s;
  const bt = { ...(cur.by_task ?? {}) }; const t = bt[task] ?? { calls: 0, usd: 0 };
  bt[task] = { calls: t.calls + 1, usd: t.usd + usd };
  await saveAiSettings(owner, { ...cur, spent_usd: (cur.spent_usd ?? 0) + usd, calls: (cur.calls ?? 0) + 1, by_task: bt });
}
/** True while today's fal spend is under the owner's daily cap. */
export async function falBudgetOk(userId?: string): Promise<boolean> {
  const { s } = await getAiSettings(userId);
  return (s.spent_usd ?? 0) < s.daily_cap_usd;
}
