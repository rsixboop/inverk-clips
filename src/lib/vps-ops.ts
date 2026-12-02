// Pure rules for the VPS agent: the only operations the app may ask it to run, and the connection badge.
import { z } from "zod";

const REDDIT = /^https:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\/([A-Za-z0-9_]{2,21})\/comments\/([a-z0-9]{3,12})(?:\/|$)/i;
/** Reddit post URL → studio story key (stories.id = t3_<id>). */
export function parseRedditUrl(url: string): { community: string; id: string } | null {
  const m = REDDIT.exec(url.trim());
  return m?.[1] && m[2] ? { community: m[1], id: `t3_${m[2].toLowerCase()}` } : null;
}

export const tiktokPostSchema = z.object({
  agent_id: z.string().uuid(), job_id: z.string().uuid(), channel_id: z.string().regex(/^[a-f0-9]{24}$/),
  authorized_channel_id: z.string(), text: z.string().min(1).max(2200),
  mode: z.enum(["draft", "schedule", "publish", "queue"]), due_at: z.string().datetime().optional(),
  thumbnail_offset_ms: z.number().int().min(0).max(600_000).optional(), // TikTok cover frame (agent 1.10+, Buffer video metadata.thumbnailOffset)
}).strict().superRefine((a, ctx) => {
  if (a.authorized_channel_id !== a.channel_id) ctx.addIssue({ code: "custom", message: "Подтвердите выбранный аккаунт" });
  if (a.mode === "schedule" && (!a.due_at || Date.parse(a.due_at) <= Date.now())) ctx.addIssue({ code: "custom", message: "Нужно будущее время UTC" });
  if (a.mode !== "schedule" && a.due_at) ctx.addIssue({ code: "custom", message: "Время допустимо только для расписания" });
});

export function tiktokIdemKey(a: z.infer<typeof tiktokPostSchema>) {
  return `tiktok:${a.job_id}:${a.channel_id}:${a.mode}:${a.due_at ?? "once"}`;
}

export const VPS_OPS = {
  "reddit.add": z.object({ url: z.string().max(500).refine((u) => !!parseRedditUrl(u), "Нужна ссылка reddit.com/r/<sub>/comments/<id>/"), title: z.string().max(300).optional(), body: z.string().max(40000).optional() }).strict(),
  "collect.set": z.object({ enabled: z.boolean(), minutes: z.number().int().min(5).max(1440) }).strict(),
  "service.restart": z.object({ unit: z.string().regex(/^[a-zA-Z0-9@._-]+\.service$/).max(80) }).strict(),
  "sync.now": z.object({}).strict(),
  "buffer.refresh": z.object({}).strict(),
  "buffer.check_post": z.object({ post_id: z.string().regex(/^[a-f0-9]{24}$/) }).strict(),
  // Explicit user click only; Buffer saves it as a draft (saveToDraft), never publishes.
  "buffer.create_draft": z.object({ channel_id: z.string().regex(/^[a-f0-9]{24}$/), text: z.string().min(1).max(2200), video_url: z.string().max(1000).regex(/^https:\/\/[^\s]+$/, "Нужна HTTPS ссылка на видео") }).strict(),
  "buffer.ready_post": z.object({ job_id: z.string().uuid(), channel_id: z.string().regex(/^[a-f0-9]{24}$/), authorized_channel_id: z.string(), text: z.string().min(1).max(2200), video_url: z.string().url().startsWith("https://"), mode: z.enum(["draft", "schedule", "publish", "queue"]), due_at: z.string().datetime().optional(), thumbnail_offset_ms: z.number().int().min(0).max(600_000).optional() }).strict().refine((a) => a.channel_id === a.authorized_channel_id && (a.mode === "schedule" ? !!a.due_at && Date.parse(a.due_at) > Date.now() : !a.due_at), "Нужно подтверждение аккаунта и корректное время"),
  // Packaging render (server-built args only): signed storage URLs, normalized layout boxes, ASS captions.
  "pack.render": z.object({
    src_url: z.string().max(3000).regex(/^https:\/\/\S+$/), upload_url: z.string().max(3000).regex(/^https:\/\/\S+$/),
    src_kind: z.enum(["vertical", "master"]), cam: z.array(z.number().min(0).max(1)).length(4).nullable(),
    game: z.array(z.number().min(0).max(1)).length(4), game_fx: z.number().min(0).max(1), ass: z.string().max(400_000),
    sheet_upload_url: z.string().max(3000).regex(/^https:\/\/\S+$/).optional(), // agent 1.7+: frame contact sheet for the safety check
    trim_start: z.number().min(0).max(600).optional(), trim_dur: z.number().min(1).max(600).optional(), // agent 1.9+: smart start/end
  }).strict(),
  // YouTube (agent 1.11+): device-flow connect, server-built uploads; OAuth client + refresh tokens stay on the VPS.
  // Withdraw a queued post our autopost created (👎 or failed safety after queueing); agent 1.15+.
  "buffer.delete_post": z.object({ post_id: z.string().regex(/^[a-f0-9]{24}$/) }).strict(),
  "youtube.connect": z.object({}).strict(),
  "youtube.refresh": z.object({}).strict(),
  "youtube.disconnect": z.object({ channel_id: z.string().regex(/^UC[\w-]{22}$/) }).strict(),
  "youtube.upload": z.object({
    job_id: z.string().uuid(), channel_id: z.string().regex(/^UC[\w-]{22}$/), video_url: z.string().max(3000).regex(/^https:\/\/\S+$/),
    title: z.string().min(1).max(100), description: z.string().max(5000), tags: z.array(z.string().max(60)).max(30),
    privacy: z.enum(["private", "unlisted", "public"]), category_id: z.string().regex(/^\d{1,3}$/).optional(),
  }).strict(),
} as const;
export type VpsOp = keyof typeof VPS_OPS;
export const VPS_OP_NAMES = Object.keys(VPS_OPS) as VpsOp[];

export function parseOp(op: string, args: unknown): { op: VpsOp; args: Record<string, unknown> } {
  if (!(op in VPS_OPS)) throw new Error(`Операция не разрешена: ${op}`);
  return { op: op as VpsOp, args: VPS_OPS[op as VpsOp].parse(args ?? {}) as Record<string, unknown> };
}

/** Mirror kinds the server accepts; only non-secret, allowlisted fields are sent by the agent. */
export const MIRROR_KINDS = ["stories", "settings", "buffer:channels", "buffer:posts", "buffer:error", "youtube:auth", "youtube:channels", "youtube:videos"] as const;

export const HEARTBEAT_S = 30;
export type AgentState = "never" | "online" | "stale" | "revoked";
export function agentState(a: { last_seen_at: string | null; revoked_at?: string | null } | null | undefined, now = Date.now()): AgentState {
  if (!a) return "never";
  if (a.revoked_at) return "revoked";
  if (!a.last_seen_at) return "stale";
  return now - Date.parse(a.last_seen_at) <= HEARTBEAT_S * 2.5 * 1000 ? "online" : "stale";
}

export type ServiceInfo = { active: string; sub?: string; result?: string; since?: string };
export function failedServices(services: Record<string, ServiceInfo> | null | undefined): string[] {
  return Object.entries(services ?? {}).filter(([, s]) => s.active === "failed" || (s.result && s.result !== "success")).map(([u]) => u);
}

/** Buffer TikTok operations need agent 1.2 or newer (1.3 adds rate-limit backoff and single-request refresh). */
export function agentSupportsBuffer(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 2));
}

/** Clip packaging renders on the VPS from agent 1.5. */
export function agentSupportsPack(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 5));
}

/** Buffer queue mode ("addToQueue" without draft) needs agent 1.6. */
export function agentSupportsQueue(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 6));
}

/** pack.render trim_start/trim_dur (smart start/end of packaged clips) needs agent 1.9. */
export function agentSupportsTrim(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 9));
}

/** YouTube connect/upload need agent 1.11. */
export function agentSupportsYoutube(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 11));
}

/** buffer.delete_post needs agent 1.15. */
export function agentSupportsDelete(version?: string | null): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? "");
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 15));
}
