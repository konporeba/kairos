<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Chat with Tasks (S-17)

- **Plan**: context/changes/chat-with-tasks/plan.md
- **Scope**: All phases (1–4 of 4)
- **Date**: 2026-12-23
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 4 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

All automated checks pass on HEAD after a clean `db:reset`: test:db 873, test:functions 229, jest 804, lint, typecheck and build:web. Every manual row was confirmed by the owner, except 2.4 and 2.5, which were run in this session at the owner's request and passed (live check 5/5; curl streamed status lines, then one message event).

Every contract item in the plan is implemented. The documented deviations match what was described: the 50-message trigger, writes of up to 500 tasks validated in parts of 50, proposal task lists, per-batch Undo, where the threshold test lives, and the extra deps.ts and specs_test.ts. Owner filtering on every server query, re-validation on Confirm, the atomic Confirm claim and the confirm rule (no bypass found) all hold.

## Findings

### F1 — Applied changes can lose their Undo on the reply when the worker stops mid-request

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-chat/index.ts:41-44; supabase/functions/task-chat/chat.ts:556-579
- **Detail**:
  - After a disconnect, `cancel()` drains the turn's generator without `EdgeRuntime.waitUntil`. The repo's `_shared/background.ts` exists because the runtime may stop a worker once the response ends. If it stops mid-turn, writes already made stay applied, but no reply row records their `batch_ids`.
  - `confirmProposal` sets `confirmed` before any part runs and saves `batch_ids` only once, at the end. The plan says it "appends each part's batch_id". A cut-off Confirm therefore leaves applied parts with no Undo on the reply.
  - In both cases the changes stay undoable in AI activity, so nothing is lost or hidden.
- **Fix**:
  - Wrap the drain in `inBackground(...)` (waitUntil) and stop `pull` from enqueueing after a cancel.
  - In `confirmProposal`, save `batch_ids` after each part.
  - Strength: uses the codebase's own guard, and makes the reply's Undo survive a crash part by part.
  - Tradeoff: one extra small update per part (at most about 10 per Confirm).
  - Confidence: MED. The runtime's behaviour on disconnect wasn't tested here.
  - Blind spot: whether `waitUntil` keeps a streaming worker alive after the client aborts. Check by hand by aborting a curl mid-turn.
- **Decision**: FIXED — cancel() drains through inBackground (waitUntil) and pull() stops after a cancel; Confirm saves batch_ids after each part. Checked: a curl cut off after the first status line still got its reply saved 3 s later.

### F2 — A tapped choice's label is sent unfenced as the owner's request

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/app/chat.tsx:193; supabase/functions/task-chat/chat.ts:207-208, 227
- **Detail**:
  - `onPick` sends `c.label` as the message. On the server it lands outside every fence, as "The owner's message", which the system prompt treats as the only real request.
  - Labels are written by the model, usually from task titles. Titles can come from email, meeting notes or research, so a crafted title can become an instruction.
  - Deletes and big changes still wait for Confirm, the owner sees the label before tapping, and every change is undoable.
  - The server also never checks that the `pickedTaskIds` came from the last reply's choices.
- **Fix**: on the server, when `pickedTaskIds` is set, render the turn as `The owner tapped an option you offered:` followed by the label inside `<choice>…</choice>` and the ids. Optionally keep only ids found in the last reply's `choices`.
  - Strength: the label stays visible in history, but the model sees it as data, and the request becomes "act on these ids".
  - Tradeoff: a small change to the prompt; the live check should be run again.
  - Confidence: HIGH. The fence pattern is already used for every other untrusted text.
  - Blind spot: none significant.
- **Decision**: FIXED — a tapped option is rendered as "The owner tapped an option you offered" with its label in <choice> and the ids to act on (never as the owner's message); picked ids are kept only if the last reply offered them. New Deno test; the live check gained a pick scenario and holds 6/6.

### F3 — "Send your message again to retry" after a partial apply can repeat the changes

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-chat/chat.ts:477-488, 215-218
- **Detail**:
  - A failed reply that applied changes still says "Send your message again to retry", and "Try again" re-sends the same message.
  - History only notes "[Changes applied.]", so a retry of "add X, Y, Z" can create them twice (`create_tasks` is not idempotent).
  - If saving the reply itself fails after writes, the batch ids are only kept in memory.
- **Fix**:
  - When batches were applied, word the failed reply as "Some changes were made (Undo below); check them before sending again."
  - Have the history note list what was applied (tool and count).
  - Log the batch ids when saving the reply fails.
- **Decision**: FIXED — after a partial apply the failed reply says what was already done ("Already done: Move 1 task") and asks the owner to check before asking again; it no longer suggests a resend, and the app hides Try again on it. When saving the reply fails, the batch ids are logged and the error text points to AI activity. Test updated.

### F4 — No test for Confirm with a failing part

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/task-chat/chat_test.ts
- **Detail**: The `confirmProposal` contract says that if a part fails, it stops, sets `proposal_status 'failed'` and keeps the applied parts. The code does this, but no test pins it.
- **Fix**: Add a test: 63 tasks, where the second `apply` throws. Expect `failed`, `batch_ids` = [batch-1], and an error event that carries the reply.
- **Decision**: FIXED — new Deno test: a 63-task Confirm whose second part fails ends 'failed', keeps batch-1 (saved on the message after part 1) and applies nothing more.

### F5 — An immediate write applies only its first 50 entries

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-chat/chat.ts:526
- **Detail**: Targets are de-duplicated, so more than 50 entries naming at most 5 distinct tasks pass the rule. The immediate path then runs only `checked.parts[0]`, drops the rest silently and reports success.
- **Fix**: On the immediate path, refuse with "Send each task once" when `parts.length > 1`.
- **Decision**: FIXED — an immediate write that splits into more than one part (repeated tasks) is refused with "name each task once per call"; new Deno test.

### F6 — task-chat lacks the `unhandledrejection` guard its siblings use

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/functions/task-chat/index.ts
- **Detail**: kairos-mcp, task-research, ai-sort and others install `globalThis.addEventListener('unhandledrejection', …)` ("A stray rejection must not kill the worker mid-request"). task-chat streams generators and starts background AI sorts without it.
- **Fix**: Add the same guard as kairos-mcp/index.ts:35-39.
- **Decision**: FIXED — task-chat installs the same unhandledrejection guard as kairos-mcp.

### F7 — Small screen drifts from the plan

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/app/chat.tsx:218, 59-60; src/app/(tabs)/index.tsx:127-130
- **Detail**:
  - While a turn runs, the input stays editable; only Send is disabled.
  - Offline, Today's "Chat" link is greyed out, but "Chat needs a connection" appears only as an accessibility label.
  - After the chat is reopened, the cap state and the per-reply undo notes are forgotten, so an undone reply shows "Undo" again.
- **Fix**:
  - `editable={!busy && !offline && !capped}`.
  - Show "Chat needs a connection" as visible text on Today when offline.
  - Hide Undo when none of the reply's batch changes are still active (use `undoIdsFor` on render).
- **Decision**: FIXED — the input is disabled while a turn runs; Today shows "Chat needs a connection" as visible text when offline; a reply whose changes are all undone (on the device) shows "Undone." instead of Undo (allUndone helper, Jest test).

### F8 — A proposal is dropped when the same turn then fails

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/task-chat/chat.ts:476-480
- **Detail**: If a proposal was made and a later model call fails or hits the call limit, the failed reply is saved without it. Nothing was applied, but the owner has to resend.
- **Fix**: Save the proposal (pending) on the failed reply too, so Confirm still works.
- **Decision**: FIXED — a proposal made before a failure stays pending on the failed reply (its text says it still waits for Confirm) and the card keeps Confirm/Cancel; new Deno test confirms it.

### F9 — Duplicate choice labels give duplicate React keys and ambiguous buttons

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/components/chat-message.tsx:53; supabase/functions/task-chat/chat.ts (askSchema)
- **Detail**: `key={c.label}`. `askSchema` doesn't enforce unique labels, so two tasks with the same title give identical buttons.
- **Fix**: Key by index, and refuse duplicate labels in `askSchema` (a refine), so the model retries with labels that tell the tasks apart.
- **Decision**: FIXED — choice buttons are keyed by position; ask_owner refuses options with the same label (case ignored), telling the model to add what tells the tasks apart (date or list). New Deno test: the model's retry with distinct labels is what the owner sees.

### F10 — No prompt caching across the up to 8 calls of a turn

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/_shared/claude.ts:57-62
- **Detail**: Each call resends the system prompt, 10 tool schemas, the context and earlier tool results (a `list_tasks` result can hold 100 tasks). This doesn't affect the Supabase Free limits, but it adds Anthropic cost and latency.
- **Fix**: Add a `cache_control` breakpoint on the last tool and the system prompt in `toolTurn`.
- **Decision**: FIXED — toolTurn sends the system prompt as a text block with a cache_control marker (it caches the tools ahead of it too) and sets top-level automatic caching, which moves a second marker onto the newest message. The live check holds 6/6 with it; cache hits themselves are not yet measured.
