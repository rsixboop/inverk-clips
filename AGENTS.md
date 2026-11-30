<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Inverk Clips architecture
- Video jobs advance one stage per call in `src/server/pipeline.server.ts` under a fenced lease (`lease_token`): every job write requires the token and a live status, and cancel/pause clear the token, so stale or cancelled work is discarded. Driven by UI polling (`tickJobs`, one stage/request), cron and the signed webhook.
- Internal job/source/event fields are written only by server code through the service client with explicit `user_id` scoping (column-level grants keep users to script/caption and source title/rights); keeps RLS clients from forging plan/provider state.
- Version jobs explicitly: workflow_version=2 uses compose or clip routes and per-operation plan.provider_tasks with durable fal/Atlas IDs and submission barriers; legacy version 1 is read-only history without paid replay, preserving output files. This prevents accidental migration charges.
- Each queued provider operation submits or polls in a bounded request; completed results are persisted before the next stage and unknown outcomes require explicit confirmed replay, preventing duplicate charges.
- fal-ai/ffmpeg-api/* is access-denied (403) for this fal account, so no route may depend on it; `submitTask` preflights every endpoint of the job's route (`ROUTE_ENDPOINTS`, empty-body probe, bounded cache) and blocks before any paid call when one is denied. Compose/clip still use ffmpeg-api and are therefore blocked until moved to the story renderer path.
- Compose uses permitted library footage or explicitly requested non-documentary illustrations; clip selects bounded transcript moments with available boundary-frame analysis, then verified fal processing operations. Web research is never treated as licensed media.
- A managed cron (`/api/public/jobs/tick`, every minute) advances jobs when no tab is open: `src/server.ts` acknowledges it and drains due jobs in `ctx.waitUntil` (~30s cap, `src/server/drain.server.ts`); stages whose AI call outlasts that (story_plan) are foreground-only via tickJobs; it only reaches the published app, so pipeline changes need a publish.
- Story route (`route=story`, `src/server/story.server.ts` + pure rules in `story-plan.ts`): plan candidates → deterministic plan validator/repair before paid calls → narrator TTS measured first → reference-grounded frames and image-to-video shots with vision QC and one bounded retry each → in-Worker narrator-first mix (`src/lib/wav.ts`, because fal compose has no gain control) → end frames via workflow-utilities/extract-nth-frame (duration read in-Worker) → each shot scaled by workflow-utilities/scale-video → in-Worker remux (`src/lib/mp4-mux.ts`, H.264 samples + PCM, no re-encode) → shared scale (PCM→AAC)/captions/finalize; per-job `plan.budget_usd` is enforced at every paid submit barrier. Calibration is versioned in `STORY_CALIBRATION`; viewer feedback is stored per user in `provider_configs` (provider `story_feedback`) and fed into new plans.
- All external URLs pass `src/lib/url-guard.ts` (https, public DNS, HEAD-only, size cap); provider outputs are downloaded via `src/lib/output-fetch.ts` (host allowlist, per-hop checks, streamed cap) and verified by `src/lib/mp4-inspect.ts`; YouTube/Twitch and channels remain reference-only until a documented permitted ingestion method is verified; users supply owned/licensed files instead.
- Provider errors are classified in `src/lib/providers/http.ts` (validation/no_media/auth/credits/rate/network) with sanitized details stored in plan.provider_errors; a fal `no_media_generated` result marks the task failed and uses the asset's single retry under a new key with a compact prompt, so the user sees the real cause instead of a balance hint.

## AI provider (owner decision, overrides the Lovable gateway rule above)
- Lovable AI credits ran out (2026-11-28); all model calls (scene, event, dialogue judge, clip description, pipeline planning, news script, caption translation) go through `src/lib/providers/llm.server.ts` → fal.ai OpenRouter router (OpenAI-compatible chat completions, `FAL_KEY`). Call sites keep the old request shape and only call `aiRespond(req, { task })`.
- Cost rules: the periodic scene log runs every 5 min on Twitch (Helix already reports the game; 60 s elsewhere); clip descriptions (high-detail frames) are skipped for live clips whose category resolved to none of the owner's categories. The speech judge runs at most once per channel per 2 min (`provider_configs` "judge_at:<monitor>") and keeps only 8/10+ on the shared strict rubric in `src/lib/moment.ts` (~8 posts/day need far fewer than the ~80 speech clips 0.65 produced).
- Category gate (`src/server/category-gate.server.ts`): while a Twitch stream's fresh category (Helix log) is outside the owner's categories there is no live Whisper, scene log, event scan or claim (such highlights become "unavailable" with the reason); unknown/stale categories never block. fal Whisper is charged into the same daily ledger at a measured flat rate (`WHISPER_USD_PER_CALL`, tasks whisper_live/whisper_clip) so the cap covers all fal spend; live Whisper stops at the cap, clip/package subtitles are charged but not blocked. Live 60 s speech chunks use fal Wizper (`fal-ai/wizper`, ≈$0.0005/audio-min vs Whisper ≈$0.0032/call; request ids prefixed `wz-` so polls hit the right model); a Wizper submit error or a timestamp-less result writes `provider_configs` "asr_fallback" and live chunks use Whisper for 24 h. Clip/package subtitles stay on Whisper (word-level timings for highlighted captions).
- Vision/text models and a daily USD cap live in `provider_configs` (provider `ai`, owner row); every call checks the cap first and records cost (response `usage.cost`, else OpenRouter list price). Benchmarks use rows `ai_bench:<clip>|<model>|<task>` with a hard cumulative cap (`BENCH_CAP_USD`) and a status compare-and-set claim, never the daily cap.

## GTA VI news editorial quality bar
- Apply to **every new GTA VI news short**, not only the existing 212 GB example. A successful encode is not a creative-quality pass.
- Build from a source-verified factual angle. Write punchy narration first, generate/measure audio per phrase, and time visuals from the measured speech; never guess line boundaries or stretch a clip to make the length fit.
- Make a scene explain its narrator line. Storage -> disk usage/library; downloads -> actual download illustration; locked release -> lock/calendar; deleting a game -> selected game tile/trash icon. An unrelated GTA character close-up or city still is atmospheric b-roll, never proof of a technical claim. If an exact visual is missing, create a clearly illustrative overlay or block for review instead of silently substituting random footage.
- **No spoiler captions**: forbid generic lower-thirds like "LOCAL TIME", "RELEASE DATE", "PRELOAD", "YOUR INTERNET", or any repeated short summary that gives away the next spoken sentence. Show only a high-impact statistic or contextual symbol at/after the moment the narration reaches it. Keep attribution discreet and only when the source is actually being discussed.
- Cuts follow idea changes and the phrase, not an automatic fixed 1.6-second timer. Use a mixture of shot durations and avoid consecutive repeats of the same faces. Use full-screen cards sparingly or not at all.
- Use owned/licensed footage and official images only as illustration, not fabricated gameplay. No slowed clips, repeated frames or misleading fake console screenshots.
- A quiet but engaging **original**, non-GTA-copyrighted instrumental underscores narration. Mix speech first and target approximately -16 to -18 LUFS overall, peak <= -1 dBTP; ensure music remains intelligible underneath and does not compete with narration.
- Before showing a generated video as finished, inspect representative frames, check narration-to-visual alignment for the intro, middle and CTA, listen or explicitly disclose if audio listening was unavailable, run ffprobe and full decode, and compare against prior version. If a cut misses the meaning, repair that cut before publishing.
- The script `scripts/news-render/render-storage212.py` demonstrates narration-timed visual reveals and original music for the 212 GB topic. Its story content is **topic-specific**: do not reuse its lines/images for unrelated news.
- Live highlights: see `src/server/AGENTS.md`.

## Buffer (TikTok bridge)
- Buffer API is rate limited per plan (15 min / 24 h / rolling 30 days). The VPS agent (`public/vps/inverk_agent.py`, 1.3+) refreshes once per `BUFFER_REFRESH_S` (2 h) with ONE aliased GraphQL request per organization (channels + sent/draft/scheduled), caches org IDs and field discovery for 24 h, and on any 429 persists a backoff (`buffer.json`, reset from Retry-After/RateLimit-Reset, else exponential) that blocks every Buffer call, including manual refresh and posting. Never add per-status or per-channel polling loops. Agent 1.4+ also persists `last_refresh_at` (restarts never force a call), enforces a 10-minute minimum gap for every refresh (automatic, manual, after posting) and caches post status checks for 10 minutes; the server dedupes `buffer.refresh`/`buffer.check_post` commands per 10-minute window regardless of client idem keys. Replacing `buffer.key` clears the old key's backoff.
- Follower counts are shown only when Buffer's schema exposes a numeric follower field on `Channel` (discovered by daily introspection, never guessed into the main query); otherwise `followers_note` explains the gap.
