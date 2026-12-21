# Ready-by Forecast (S-20) — Plan Brief

> Full plan: `context/changes/ready-by-forecast/plan.md`

## What & Why

When a client asks "when will it be ready?", you open the task and copy an honest date range with a confidence level. Kairos then remembers what you promised and warns you when that date is at risk (PRD FR-025). A date sent to a client is a commitment, so the forecast has to allow for a normal bad week.

## Starting Point

Learned estimates (S-19) already give each task a usual time, a range and a sample count. The week plan looks only 7 days ahead, skips part of the backlog and never splits a task, so it can't say when any given task will be done. Nothing stores a date you shared, and copying text is new to the app.

## Desired End State

The task screen shows "Ready Tue 29 – Thu 31 Dec · Medium confidence", with the reason. One tap copies a Polish or English sentence and records the promise. If the promise gets into trouble, a card on Today says so and offers the new date to copy.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Range | Good case (usual times) to bad case (long times, 20% of each day kept for new work) | The late date survives a normal bad week. |
| Days with no meetings stored | Your average meeting load from the last 14 days | Empty future days would make promises too early. |
| Long tasks | Spread over days, in the forecast only | Big tasks are the ones clients ask about. |
| Work ahead | Today's plan, tasks given a day, higher quadrants, same-quadrant tasks with a due date | Backlog nobody is waiting for shouldn't delay a promised task. |
| What counts as shared | Copying, with "Not shared" to undo | Nothing to remember on a busy day. |
| Due date | The toast offers "Set due…" | You stay in charge of your dates. |
| Text | Copy PL and Copy EN, last used first | Ready to paste for any client. |
| At risk | "Tight" on the task when the bad case misses; a warning on Today when the good case misses too | Today warns only about real trouble. |
| Where it warns | A card on Today, no push | Works offline, with no second copy of the planner on the server. |
| Confidence | Fixed rules, with the reason shown | You can see what would improve it. |

## Scope

**In scope:**
- Forecast rules, confidence and reason
- A synced log of shared dates
- The ready-by section on the task screen, with copy in two languages
- The at-risk card on Today

**Out of scope:**
- Push warnings and any server-side forecast
- Splitting long tasks in the day and week plans
- Separate promises per client on one task
- Reports on promises kept (S-26) and project health (S-25)
- Public holidays (mark them as days off)

## Architecture / Approach

`forecast.ts` runs a day-by-day simulation on the device, once for the good case and once for the bad case. Each day's free minutes go to the work ahead first, then to the task. `ready-by.ts` holds the shared-date model, its state and the text. Shares sync through `apply_changes` into a new `ready_by_shares` table, following the time log from S-19. The planners and existing tasks don't change.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Forecast rules | Range, confidence and reason, with tests | A rule that looks right but promises too early |
| 2. Shared dates | Synced table, promise state, text in both languages | The migration must reach production before the web build |
| 3. Task screen | Forecast, copy, "Set due", "Not shared" | Copying on iPhone must start directly in the tap |
| 4. At-risk card | Warning on Today with a new date to copy | One more card on a busy Today screen |

**Prerequisites:** S-19 (done). No new secrets, Edge Functions or paid services.
**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Time history is nearly empty, so most forecasts start at Low or Medium confidence.
- With no calendar imported in the last 14 days, the forecast assumes no meetings and lowers the confidence.
- The limits (20% for new work, 1.5× for unknown tasks, 5 and 10 work days, 8 similar tasks) are first guesses.
- The Today warning comes when a miss is already likely. "Tight" on the task screen is the earlier sign.
- Copying only to look at the text also records a promise, unless you tap "Not shared".

## Success Criteria (Summary)

- You can answer "when will it be ready?" in two taps, with text ready to paste.
- Every date you share is watched, and Today warns you before the promised day when the plan no longer makes it.
- Forecasts never change a date, list or priority without your tap.
