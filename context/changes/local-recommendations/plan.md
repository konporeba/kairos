# Research Agent (S-28 + S-29) Implementation Plan

## Overview

Give tasks a research agent. When a task needs outside information, the AI suggests "Research this?". The owner taps, and a backend job researches the web and writes ranked results onto the task. There are three kinds:

- **Places and services near the owner's home area:** top 3 (FR-036).
- **Products:** top 5, one per model, each with its best-priced shop and up to 2 other shops (FR-037).
- **Topic research:** a short write-up with its sources (new, at the owner's request on 2026-12-22).

The owner can pick an option, which pins it on the task. The app never books, orders, pays or contacts anyone.

## Current State Analysis

- **No research code:** nothing searches the web yet. AI calls go through Supabase Edge Functions with keys held as function secrets (`supabase/functions/_shared/claude.ts`, Haiku 5.5, zod structured output via `zodOutputFormat`).
- **No home location:** `public.owner_settings` (`20261213120000_owner_settings.sql`) holds `time_zone` and other per-owner settings. The PRD NFR says local recommendations use only the home location set in settings, never the device's location.
- **Job pattern:** `ai-sort` (`supabase/functions/ai-sort/index.ts:1-6`) shows the two-caller shape:
  - The device calls with the owner's JWT, right after its work.
  - A pg_cron + pg_net sweep calls with the `x-kairos-cron` header for anything missed. It writes `job_runs`, and the job is listed in `JOBS` (`src/lib/job-health.ts:22`).
- **Function limits:** Edge Functions have a 150 s wall clock and 2 s CPU per call on the Free plan. CPU is not a problem because the function waits on the provider, but wall clock is: a research run must be bounded to finish within 150 s.
- **AI sorting:** `tidyTask` (`_shared/claude.ts:15-24`) already returns title and keywords from the sort. It is the natural place to also classify whether a task needs research.
- **No notes:** tasks have no notes field yet (S-15 is not built).

## Desired End State

**Account → Research:** the owner sets a home area (free text, such as "Kraków, Podgórze") and a radius (10, 25 or 50 km).

**On a task screen:**
- **Research button:** "Research", with a kind picker (Nearby / Products / Topic) and an optional "what to look for" line.
- **While a run is going:** the task shows "Researching…". Results appear without leaving the screen.
- **Results by kind:**
  - **Nearby:** up to 3 places, each with name, rating and review count, distance, contact, link, and a one-line reason.
  - **Products:** up to 5 products, each with name, best price and shop, up to 2 other shops, a review summary, link, and a reason.
  - **Topic:** a short write-up with linked sources.
- **Short lists:** when fewer good options exist, a note says why ("Only 2 well-reviewed services within 25 km").
- **Run details:** each result set shows when it was researched.
- **Re-runs:** a re-run replaces the results. The previous set stays under "Earlier results (date)".
- **Pick:** picking a nearby or product option pins "Chosen: …" at the top of the task, with the link and the price or contact. Picking again or Unpick changes it. Nothing else on the task changes.
- **Failures:** a failed or timed-out run shows "Couldn't finish research — Retry". Research needs a connection; offline, the button says so.

**AI suggestions:**
- AI sorting marks tasks that look like they need research with a likely kind.
- Those tasks show "Research this? (Nearby)" on the task screen, with Research and Dismiss, plus a small marker in task rows.
- Dismissed suggestions never come back for that task.
- Runs start only on the owner's tap.

**Server side:**
- **Jobs:** a `research` sweep every 5 minutes picks up runs the app didn't finish. It retries once, then marks them failed, and writes `job_runs`. Kairos warns if it stops.
- **Daily cap:** at most 20 runs per day per owner. Over the cap, the button explains it.

**Docs:** the PRD records the new kinds (top 5 products, topic research) and resolves Open Question 5. Roadmap S-28 and S-29 are both delivered by this change.

### Key Discoveries:

- **Two callers:** follow `ai-sort` (device call plus a cron sweep with `x-kairos-cron`, `verify_jwt` off and checked in code, `job_runs` written by the sweep), `supabase/functions/ai-sort/index.ts:1-40`.
- **Claims:** an atomic `claim_*` RPC lets device and sweep never run the same work twice (`claim_ai_sort`). Mirror it for research runs.
- **Error mapping:** `task-breakdown` maps errors to 400 bad input, 404 missing task and 503 provider failure. It fences task text as data (`<task>`) and uses `{ timeout, maxRetries: 0 }` (impl-review F6 of S-21).
- **Web search tool:** Claude's hosted web search (`web_search_20260318`) runs on Anthropic's side. It takes `max_uses` and `user_location: { type: "approximate", city, region, country, timezone }`, so the town or district level fits directly. Errors come back as a result block, not an exception. A long turn can end in `pause_turn` and must be continued.
- **Model:** Opus 5.5 (`claude-opus-5-5`) at effort `medium`. Thinking can't be disabled on it. Include server-side refusal fallbacks (`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`) and check `stop_reason` before reading content.
- **Free plan:** research text is small. Only the current and previous result sets are kept per task. Results are fetched per task, not synced to every device, so egress stays low.

## What We're NOT Doing

- **No acting outside the app:** no booking, ordering, paying or contacting anyone (PRD Non-Goals). Links open in the browser.
- **No device location:** it is never read. Only the saved home area is used.
- **No automatic runs:** the AI only suggests. Runs start on the owner's tap.
- **No follow-up chat about results:** that is FR-038 and belongs to S-17 (chat-with-tasks).
- **No price tracking or alerts.**
- **No full history:** only the current and previous result sets are kept.
- **No offline research and no syncing of results to the offline store.**
- **No notes:** the chosen option is pinned on the task (S-15 adds notes later).
- **No Raspberry Pi or Managed Agents runner:** depth is bounded by the 150 s function limit (owner decision).

## Implementation Approach

The research run is a row that moves through statuses: `queued → running → done | failed`.

- **Starting a run:** the app calls an RPC that checks the cap, the one-active-run-per-task rule and the connection. It inserts the run, then calls the `task-research` function with the run id.
- **Running:** the function claims the run atomically and calls Opus 5.5 with web search (a few searches, bounded by a time guard). It then converts the findings into a structured result for the run's kind and saves it.
- **Missed runs:** if the app closed or the call dropped, the sweep claims runs that are queued or stale.
- **Delivering results:** the task screen reads the runs for its task, refetching while a run is active.
- **Suggestions:** the AI sort adds a `research_kind` classification to `tidyTask`, written to an AI-only field on the task.

## Critical Implementation Details

- **Timing and lifecycle:** the 150 s wall clock covers the whole call: claim, model turns including `pause_turn` continuations, and the save.
  - Keep an overall deadline of about 120 s.
  - Cap `max_uses` at about 6.
  - If the deadline passes, stop and save what's usable or mark the run failed with a reason.
  - The sweep treats a `running` run older than 3 minutes as stale: retry once (`attempt` 2), then mark it failed. This mirrors the `weekly-summary` attempt claims.
- **Structured output with web search:** verify in Phase 2 that `output_config.format` (zod) can be combined with the web search tool on this SDK and model. If not, do two steps: a research turn with web search, then a second call with no tools that turns the transcript into the zod schema. Citations can't be combined with `output_config.format`, so keep source URLs as schema fields.
- **Prompt safety:** task text and web content are data, not instructions.
  - Fence the task as `<task>`.
  - The system prompt says the agent only proposes options and never acts.
  - Validate every URL as `http(s)` before saving or showing it.

## Phase 1: Home area and research data

### Overview

Settings and the database side: where research may look, how runs and results are stored, and the actions that start, claim and pick. Also the PRD and roadmap updates.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270111090000_research.sql`

**Intent**:
- Add the owner's home area and radius.
- Add research runs with their results.
- Add the RPCs the app and the function use.
- Put RLS on every new table.

**Contract**:
- **`owner_settings` columns:** `home_area text` (1–120 chars, null = not set) and `research_radius_km smallint` (10, 25 or 50, default 25). Writable by the owner like the other settings columns.
- **`public.research_runs` columns:**
  - `id`, `owner_id`, `task_id`, `kind` (`nearby | products | topic`), `query text` (optional owner hint, ≤ 300 chars)
  - `status` (`queued | running | done | failed`), `attempt smallint`, `claimed_at`, `error text`
  - `result jsonb` (null until done), `model text`, `created_at`, `finished_at`
  - `chosen_index smallint` (null = none chosen)
- **`research_runs` rules:** RLS `owner_id = auth.uid()` for select. No direct insert, update or delete for `authenticated`: writes go through the RPCs below or the service role. A partial unique index allows only one `queued`/`running` run per task.
- **`public.start_research(p_task uuid, p_kind text, p_query text) returns uuid`:** security definer.
  - Checks the task is the caller's and not deleted.
  - Checks that `nearby` has a `home_area` set; otherwise it raises `22023` with a message the app shows.
  - Checks the daily cap of 20 runs per owner, counted on the owner's local day by `time_zone`.
  - Inserts a `queued` run.
  - Keeps only the newest 2 finished runs per task (current + earlier) and deletes older ones.
- **`public.choose_research_option(p_run uuid, p_index smallint)`:** sets or clears `chosen_index` on a `done` run of the caller's, within the result's option count. Choosing on one run clears the choice on the task's other run.
- **`jobs.claim_research(p_run uuid, p_sweep boolean)`:** service role only. Atomically moves a `queued` run, or a stale `running` run with `attempt < 2`, to `running` and increments `attempt`. With `p_sweep` it claims up to 3 eligible runs. It marks a stale run with `attempt >= 2` as `failed`.
- **Cron:** `cron.schedule('research-sweep', '*/5 * * * *', …)`, calling the function via `net.http_post` with the cron header, as in `20261217120000_ai_sort.sql:110-121`.

#### 2. pgTAP tests

**File**: `supabase/tests/research.test.sql`

**Intent**: prove ownership, the cap, one active run per task, retention and choose.

**Contract**:
- RLS hides other owners' runs, and direct writes are refused.
- `start_research` refuses another owner's task, a deleted task, and `nearby` without a home area.
- The 21st run of the day is refused.
- A second active run for the same task is refused.
- A third finished run deletes the oldest.
- `choose_research_option` refuses an out-of-range index and moves the choice between runs.
- `claim_research` doesn't hand the same run out twice and fails a twice-stale run.

#### 3. Settings in the app

**Files**: `src/lib/owner-settings.ts` (or wherever settings are read today), `src/app/account.tsx`, tests beside them

**Intent**: let the owner set the home area and radius under a "Research" section in Account.

**Contract**:
- `homeArea: string | null` and `researchRadiusKm: 10 | 25 | 50`.
- The screen explains that only this text is used and that the device's location is never read.

#### 4. Client API

**File**: `src/lib/ai-api.ts` (+ test)

**Intent**: typed calls for start, choose, fetch-runs-for-task and run (invoking the function).

**Contract**:
- `startResearch(taskId, kind, query?) → runId`
- `runResearch(runId)` is fire-and-forget: errors are swallowed because the sweep catches up.
- `researchRuns(taskId) → ResearchRun[]` (newest first)
- `chooseResearchOption(runId, index | null)`
- **`ResearchResult` type**, a discriminated union on `kind`, shared with the function:
  - **Common:** `summary`, plus an optional `shortfall` note.
  - **Nearby options:** `{ name, rating?, reviews?, distanceKm?, phone?, address?, url, reason }`
  - **Product options:** `{ name, price, currency, shop, url, otherShops: {shop, price, url}[], reviewSummary?, reason }`
  - **Topic:** `{ writeUp, sources: {title, url}[] }`

#### 5. Docs

**Files**: `context/foundation/prd.md`, `context/foundation/roadmap.md`

**Intent**: record the owner's decisions.

**Contract**:
- **FR-036:** gains topic research; recommendations stay top 3 for places and services.
- **FR-037:** becomes top 5 products, one per model, with the best shop and others.
- **Open Question 5:** struck through, with the resolution: balanced ranking (rating weighted by review count, then distance, then availability), each pick with a one-line reason.
- **Roadmap S-29:** notes that it is delivered by `local-recommendations`.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Type checking passes: `npm run typecheck`
- Lint passes: `npx expo lint`
- Unit tests pass: `npm test`

#### Manual Verification:

- Account shows the Research section. Home area and radius save and survive a reload.
- Clearing the home area works, and the explanation about the device's location is shown.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: The research job

### Overview

The `task-research` Edge Function. It claims a run, researches with Opus 5.5 and web search, and saves a structured result. A sweep picks up missed runs, and the job is listed in `JOBS`.

### Changes Required:

#### 1. Research logic

**File**: `supabase/functions/task-research/research.ts`

**Intent**: pure, testable research steps, with the Claude client and DB access injected (as in `ai-sort/sort.ts`).

**Contract**:
- **Signature:** `researchRun(deps, run, task, settings, now) → { result } | { error }`.
- **Prompt:**
  - The system prompt covers the kind's rules:
    - **Nearby:** top 3 within the radius of the home area, with balanced ranking.
    - **Products:** top 5 distinct models, each with the best-priced shop and up to 2 others.
    - **Topic:** a concise write-up with sources.
  - Every pick gets a one-line reason.
  - Never pad the list: return fewer options with a `shortfall` note.
  - Use the language of the task.
  - Never act.
- **Web search:** `max_uses` 6. `user_location` comes from the home area (approximate) for `nearby`, and from `time_zone`.
- **Request:** `claude-opus-5-5`, `output_config.effort: "medium"`, server-side `fallbacks: "default"`, `{ timeout, maxRetries: 0 }`.
- **Stopping:** handle `pause_turn` by continuing until a deadline of about 120 s. Check `stop_reason` (a refusal fails the run with a plain reason).
- **Validation:** parse the result with zod (one schema per kind). Drop options with non-http(s) URLs, and cap counts at 3 or 5.

#### 2. Entry point

**File**: `supabase/functions/task-research/index.ts`

**Intent**: the two callers, following `ai-sort/index.ts`.

**Contract**:
- **Device call:** `POST { runId }` with the owner's JWT. The function checks the run is the owner's, claims it and runs it.
- **Sweep call:** `POST { sweep: true }` with `x-kairos-cron`. It claims up to 3 runs per call and writes one `job_runs` row, ok or failed, named `research-sweep`.
- **Saving:** status `done` with `result`, `model` and `finished_at`, or `failed` with `error`.
- **Responses:** 400 for bad input, 404 for a missing or foreign run, 409 when the run is already claimed, 503 on provider failure.
- **Config:** registered in `supabase/config.jsonc` with `verify_jwt` false, and added to the `test:functions` check list in `package.json`.

#### 3. Tests

**File**: `supabase/functions/task-research/research_test.ts`

**Intent**: cover each path with fakes.

**Contract**:
- Each kind builds the right prompt and tool options: `user_location` only for nearby, and the radius in the prompt.
- Fewer options pass through with `shortfall`.
- Bad URLs are dropped and counts are capped.
- `pause_turn` is continued, and the deadline stops the loop.
- A refusal or provider error becomes `{ error }`.
- Request options are `{ timeout, maxRetries: 0 }`.
- The sweep writes `job_runs` ok, and failed on error.

#### 4. Job health

**File**: `src/lib/job-health.ts`

**Intent**: list the sweep so Kairos warns when it stops.

**Contract**: `{ name: 'research-sweep', label: 'Research', intervalMs: 5 min, graceMs: 30 min }`. The sweep writes a heartbeat even when there are no runs to do, as `ai-sort-sweep` does.

### Success Criteria:

#### Automated Verification:

- Function tests pass: `npm run test:functions`
- Database tests pass: `npm run test:db`
- Type checking passes: `npm run typecheck`
- Unit tests pass: `npm test`

#### Manual Verification:

- **Local run:** with the Anthropic key set for the local functions, start a run for each kind via the RPC, then call the function.
  - The results are sensible and finish under 150 s.
  - Nearby results stay within the radius.
  - Products are distinct models.
- **Sweep:** a run left `queued` is picked up and finished, and a `job_runs` row appears.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Research on the task screen

### Overview

The owner-facing flow on the task screen: start, wait, read, re-run, pick, retry.

### Changes Required:

#### 1. Pure helpers

**File**: `src/lib/research.ts` (+ `src/lib/__tests__/research.test.ts`)

**Intent**: view logic that doesn't need React.

**Contract**:
- `currentAndEarlier(runs)`
- `isActive(run)`
- `chosenOption(runs)`, which returns the picked option and its run
- `researchedLabel(run, now)` ("Researched today 10:42")
- `kindLabel(kind)`
- `failureMessage(run)`

#### 2. Research panel

**File**: `src/components/task-research.tsx`

**Intent**: one component holding the start controls, the running state and the results.

**Contract**:
- **Props:** `{ task }`.
- **Before any run:** a Research button. Tapping it shows a kind picker (Nearby / Products / Topic) and an optional "what to look for" line, then Start.
- **Disabled states:**
  - Offline: "Research needs a connection".
  - Nearby without a home area: "Set your home area in Account", linking there.
  - Cap reached: shows the server's message.
- **While active:** "Researching…" with the kind, refetching every few seconds until it is done or failed.
- **Results:** option cards per kind, each showing the reason. Links open in the browser. Phone numbers are shown as text the owner can tap to call themselves.
- **Topic results:** the write-up plus a sources list.
- **Run footer:** a `shortfall` note when present, then the researched-at time, then "Research again".
- **Earlier results:** collapsed under "Earlier results (date)".
- **Failed runs:** "Couldn't finish research — Retry" (starts a new run).
- **Pick:** on nearby and product cards. The picked card is marked, and Unpick clears it.

#### 3. Task screen

**File**: `src/app/task/[id].tsx`

**Intent**: show the panel and the pinned choice.

**Contract**:
- A "Chosen: <name> · <price or contact> · Open" line near the top of the task when a choice exists.
- The `TaskResearch` panel after the checklist and breakdown link.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Lint passes: `npx expo lint`
- Web build passes: `npm run build:web`

#### Manual Verification:

- In `npm run web`, do one run of each kind. "Researching…" turns into results without leaving the screen.
- Pick, then Unpick: the pinned line follows. Re-run: the earlier set shows under "Earlier results".
- Offline and no-home-area states read correctly. A failed run offers Retry.
- On an iPhone-width viewport, cards are readable and links open in the browser.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: The AI suggests research

### Overview

The AI sort notices tasks that need outside information and suggests the kind. The owner taps Research or Dismiss.

### Changes Required:

#### 1. Classification in the sort

**Files**: `supabase/functions/_shared/claude.ts`, `supabase/functions/ai-sort/sort.ts` (+ tests)

**Intent**: `tidyTask` also returns `research: 'nearby' | 'products' | 'topic' | null`, written to the task when the sort runs.

**Contract**:
- **Schema:** gains the field, and the prompt gains one rule: only tasks that clearly need outside information, such as booking a local service, buying something, or finding out how. Most tasks get `null`.
- **Writes:** the sort writes `research_hint` only when `research_dismissed_at` is null. It never writes it on tasks the owner completed.

#### 2. Task fields

**Files**:
- Migration `supabase/migrations/20270111100000_research_hint.sql`
- `sync.apply_task_change` allow-list
- `src/lib/tasks.ts`
- Test fixtures

**Intent**:
- **`research_hint text null`:** AI-written, and never written by the owner through sync.
- **`research_dismissed_at timestamptz null`:** owner-written.

Both sync like the other task fields.

**Contract**:
- `mayApply` refuses `research_dismissed_at` from the AI and `research_hint` from the owner.
- pgTAP checks for both (in `research.test.sql`).

#### 3. Suggestion UI

**Files**: `src/components/task-research.tsx`, the task row component used in lists and Today

**Intent**: surface the hint.

**Contract**:
- **When to show:** the hint is set, it isn't dismissed, and there is no run yet.
- **Task screen:** "Research this? (Nearby)" with Research, which pre-selects that kind, and Dismiss, which stamps `research_dismissed_at`.
- **Task rows:** a small "Research" marker.
- **When it goes away:** the marker disappears once a run exists or it's dismissed.

### Success Criteria:

#### Automated Verification:

- Function tests pass: `npm run test:functions`
- Database tests pass: `npm run test:db`
- Unit tests pass: `npm test`
- Type checking and lint pass: `npm run typecheck && npx expo lint`
- Web build passes: `npm run build:web`

#### Manual Verification:

- Capture "Umówić serwis piecyka gazowego" and "Buy a new kettle". After sorting, they show "Research this?" with Nearby and Products. "Call mum" shows nothing.
- Dismiss hides the suggestion for good, even after a later sort. Research from the suggestion starts the right kind.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `research.ts` helpers: current versus earlier runs, chosen option, labels, failures.
- `ai-api.ts` research calls: request shapes, and the fire-and-forget run swallowing errors.
- Settings: home area validation (length, trim) and radius values.

### Integration Tests:

- **pgTAP:** RLS, start rules (ownership, home area, cap, one active run), retention of 2, choose, claim and stale handling, hint and dismiss sync rules.
- **Deno:** each kind's prompt and tool options, structured parsing and URL filtering, shortfall, `pause_turn` with the deadline, refusal and provider errors, sweep `job_runs`.

### Manual Testing Steps:

1. Set the home area "Kraków, Podgórze" and 25 km. Research the boiler task. Check there are 3 or fewer places within reach, each with a reason.
2. Research "Buy a new kettle" as Products. Check there are up to 5 distinct models, each with the best shop and others. Pick one and check the pinned line.
3. Research a topic ("how to descale an espresso machine"). Check the write-up has working sources.
4. Close the app right after starting a run. Reopen within 5 minutes: the sweep finished it.
5. Turn the network off: the Research button explains it needs a connection.

## Performance Considerations

- **Run time:** each run is bounded to about 120 s and 6 searches. One run is active per task, with at most 20 per day.
- **Polling:** results are refetched every few seconds only while the task screen is open and a run is active, so there's no load otherwise.
- **Storage:** only 2 result sets per task.

## Migration Notes

- **Additive only:** new columns with defaults or nulls, a new table and new functions.
- **Existing tasks:** they get no hint until they're sorted again, so the suggestion appears only on new captures (and on tasks a forced re-sort touches).
- **Deploy order:** migrations, then the `task-research` and updated `ai-sort` functions, then the web build.

## References

- Roadmap: `context/foundation/roadmap.md` S-28, S-29
- PRD: FR-036, FR-037, Business Logic (research paragraph), NFR on home location
- Pattern: `supabase/functions/ai-sort/index.ts` (two callers, sweep, `job_runs`)
- Pattern: `supabase/functions/task-breakdown/` (server-side read, fenced task text, error mapping)
- Pattern: `supabase/migrations/20261217120000_ai_sort.sql:110-121` (cron + `net.http_post`)

## Addenda (implementation review, 2026-12-22)

- **Retention keeps the pick:** pruning runs when a run finishes, not when research starts. A task keeps its newest finished run, the newest done run before it, and any run holding the owner's pick (`chosen_index`). So a task holds at most 3 runs, and a pinned choice survives re-runs. The task screen notes "Your pick … is from an older research run" in that case. This refines "No full history" and "Storage: only 2 result sets per task" above.
- **Revised: 10 searches.** Each run allows up to 10 web searches (`MAX_SEARCHES`), not 6. The owner chose this after the Phase 2 live check, where the products run ran out of searches before finding 5 models. The 120 s deadline still bounds every run.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Home area and research data

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — 671fead
- [x] 1.2 Database tests pass: `npm run test:db` — 671fead
- [x] 1.3 Type checking passes: `npm run typecheck` — 671fead
- [x] 1.4 Lint passes: `npx expo lint` — 671fead
- [x] 1.5 Unit tests pass: `npm test` — 671fead

#### Manual

- [x] 1.6 Account shows the Research section; home area and radius save and survive a reload — 671fead
- [x] 1.7 Clearing the home area works and the device-location explanation is shown — 671fead

### Phase 2: The research job

#### Automated

- [x] 2.1 Function tests pass: `npm run test:functions` — af83ec6
- [x] 2.2 Database tests pass: `npm run test:db` — af83ec6
- [x] 2.3 Type checking passes: `npm run typecheck` — af83ec6
- [x] 2.4 Unit tests pass: `npm test` — af83ec6

#### Manual

- [x] 2.5 A local run of each kind gives sensible results under 150 s (nearby within radius, distinct product models) — af83ec6
- [x] 2.6 A run left queued is finished by the sweep and a job_runs row appears — af83ec6

### Phase 3: Research on the task screen

#### Automated

- [x] 3.1 Unit tests pass: `npm test` — 99bb767
- [x] 3.2 Type checking passes: `npm run typecheck` — 99bb767
- [x] 3.3 Lint passes: `npx expo lint` — 99bb767
- [x] 3.4 Web build passes: `npm run build:web` — 99bb767

#### Manual

- [x] 3.5 One run of each kind goes from Researching… to results without leaving the screen — 99bb767
- [x] 3.6 Pick/Unpick updates the pinned line; re-run keeps the earlier set under Earlier results — 99bb767
- [x] 3.7 Offline, no-home-area and failed-run states read correctly — 99bb767
- [x] 3.8 Cards are readable at iPhone width and links open in the browser — 99bb767

### Phase 4: The AI suggests research

#### Automated

- [x] 4.1 Function tests pass: `npm run test:functions` — 83ff364
- [x] 4.2 Database tests pass: `npm run test:db` — 83ff364
- [x] 4.3 Unit tests pass: `npm test` — 83ff364
- [x] 4.4 Type checking and lint pass: `npm run typecheck && npx expo lint` — 83ff364
- [x] 4.5 Web build passes: `npm run build:web` — 83ff364

#### Manual

- [x] 4.6 Boiler and kettle captures show Research this? with the right kind; Call mum shows nothing — 83ff364
- [x] 4.7 Dismiss hides the suggestion for good; Research from the suggestion starts the right kind — 83ff364
