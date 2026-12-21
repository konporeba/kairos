# Progress Reports — Plan Brief

> Full plan: `context/changes/progress-reports/plan.md`

## What & Why

Roadmap S-26 (FR-032) adds a Reports page that shows how the owner's weeks and months actually went. It covers completion, planned vs done, postpones, estimate accuracy, and a breakdown by list and project. Each section can end with a one-line takeaway written by the AI. The page is the base for the weekly review (S-27) and for the PRD's secondary success criteria: postpones trending down, forecasts trusted.

## Starting Point

Planned vs done per day (`plan_days`), every postponement, and a year of logged time are already on the device. Completed tasks older than 7 days are only on the server. Nothing records which estimate a task was planned with. No aggregate query or AI summary exists yet.

## Desired End State

The List tab has a Reports row. Reports has a Weeks (last 8) / Months (last 6) switch, with the current period marked "so far". It has five sections with simple bars, and tapping a period changes the breakdown. Where data is thin, a section says how much it has instead of showing a misleading number. One "Write takeaways" tap adds an AI line to every section that has data, and the line is marked when the numbers have changed since.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Time range | Switch between 8 weeks and 6 months | Shows both the weekly rhythm and the month-over-month trend the PRD names. |
| Where numbers come from | Server query for completion, postpones, promises and breakdowns; device for planned vs done and accuracy | Old tasks live only on the server, and a summary costs a few KB instead of syncing history. |
| Estimate accuracy | Snapshot of the estimate in force at completion (minutes + source) | Exact; counts from release on, with no backfill. |
| What counts as done | Top-level tasks, each repeat copy once, reopened not done, deleted-after-done still counted | Matches how Today counts, and history doesn't vanish. |
| Planned vs done | Done/planned on approved days, plus hit and missed days; rest, freeze and unplanned days listed but left out of the share | Same rule as the streak, so rest days aren't punished. |
| Breakdown | Top 5 lists and projects by done, then postponed, then name; the rest as "Other (N)" | Readable on iPhone, with a stated rule for ties. |
| Thin data | Show what exists with a note (accuracy needs 5 timed tasks) | Useful from week one and honest. |
| Promises | "Shared dates kept: X of Y" inside Estimates | Measures "forecasts trusted" from stored data. |
| Takeaway timing | Only when the owner taps; one button writes all sections | No cost unless asked; no new scheduled job. |
| AI input | Figures plus list, project and top-task names | Concrete lines; the same data class AI sorting already sends. |
| AI failure | Keep the last line, marked "from <date>", or "Unavailable · Retry"; numbers always show | AI never hides anything. |

## Scope

**In scope:**
- Completion estimate snapshot
- `report_summary` RPC
- Device report maths
- Reports screen with bars
- `report-takeaways` Edge Function with a stored, synced, read-only table

**Out of scope:**
- Scheduled or automatic takeaways
- Custom ranges
- List or project history
- Backfilled accuracy
- Tag, quadrant or goal breakdowns
- Export
- Charting libraries
- The weekly summary notification (S-27)

## Architecture / Approach

The device builds the periods. It fetches one per-range JSON summary from the RLS-bound `report_summary` function and works out the other sections from synced data. On tap, it sends each section's shown figures to `report-takeaways`. That function calls Claude Haiku once and upserts one row per section, with the inputs it was written from. Rows sync back read-only, and the device marks a line stale when its current figures differ from the stored inputs.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Estimate at completion | Each completion stores the estimate in force and its source | Must use the same precedence as the planner (shared helper) |
| 2. Report numbers | `report_summary` RPC + pure device maths, both tested | Server and device must agree on "done" and period edges |
| 3. Reports screen | The page, switch, bars, breakdown, notes, offline states | Dense data on a narrow screen |
| 4. AI takeaways | Button, function, stored lines, stale and failure states | Vague lines; keep the prompt tied to the figures |

**Prerequisites:** S-06, S-19 and S-25 are archived. Each phase's migration goes to production before its build. Phase 4 also deploys the function; `ANTHROPIC_API_KEY` is already set.

**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- The device's time zone is assumed to equal the owner's settings zone (Warsaw) for periods, as elsewhere in the app.
- Accuracy stays thin for weeks, because snapshots start at release and only timed or answered tasks count.
- Breakdowns use today's list or project, so a task moved after completion shows under its new list.

## Success Criteria (Summary)

- The owner can tell at a glance whether the week went to plan, where work went, and which tasks keep slipping.
- Figures match a count done by hand for a sample week and month.
- One tap gives a concrete takeaway per section, and a failing AI never hides the numbers.
