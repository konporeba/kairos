# Weekly Review (S-27) — Plan Brief

> Full plan: `context/changes/weekly-review/plan.md`

## What & Why

This is roadmap S-27 / FR-033. Each week, at a time the owner sets, a summary of the week is ready and the owner gets a push. A guided review then walks through wins and slipped tasks and ends with approving next week's plan. It closes the planning loop the week plan (S-09) and Reports (S-26) opened. It also makes the PRD's "weekly review is a habit" criterion measurable.

## Starting Point

- **Figures.** Reports already shows weekly completion, postpones and kept promises. But `report_summary` only works for a signed-in caller, so a scheduled job can't use it.
- **AI text.** AI lines are written only when the owner taps.
- **Pushes.** The minute reminders job already sends per-owner pushes with no task (the wrap-up).
- **Week plan.** The week plan is a reusable component.
- **Stuck tasks.** Stuck-task decisions (S-21) aren't built.

## Desired End State

- **Setting.** Account has "Weekly review · Sundays at 18:00", editable.
- **Summary and push.** At that moment the server stores the week's figures and a 2–3 sentence AI summary. The iPhone gets one push: "Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped. Review and plan next week."
- **The review.** The review has four steps: Summary, Wins, Slipped (Move to… / Delete / follow-up actions) and Next week (the week plan). Approving there finishes the review.
- **History.** Past weeks stay listed with ✓ or "not reviewed", and Reports shows "Reviews: 5 of the last 8 weeks".

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| When | Day and time setting, default Sunday 18:00, one push a week | Fits Sunday-evening or Friday habits, using the existing push path. |
| Which week | Mon–Sun week of the latest passed summary moment; "this week so far" before the first summary | A late Monday review still covers last week, and its figures match the Reports bars. |
| Wins | Finished projects, then the top 5 done tasks: Q1, Q2, then promise kept, then the rest, newest first; "and N more" | Real achievements lead, with a stated tiebreak. |
| Slipped | Open tasks with ≥ 1 postponement that week (most first), plus late follow-ups | Uses the same postpone data as Reports and covers delegated work. |
| Quadrant of a done task | As of its completion day | A finished task isn't "urgent" or "not urgent" by today's date. |
| AI text | Written by the server at summary time; numbers always show; Retry on failure | "Ready at a set time" holds, at one call a week. |
| Push text | A headline built from the figures, never waiting on the AI | Always correct and instant. |
| Completed | Approving next week's plan from the review's last step, or Finish review when nothing is left to approve | Matches FR-033's "ending in approving". |
| Skipped | Nothing automatic; the review stays reachable until the next summary | As safe as a skipped wrap-up, and the owner still approves. |
| Late summary | Catches up the same week; no push if the moment is more than 2 h old | No 3 a.m. pushes after an outage. |

## Scope

**In scope:**
- The review day and time settings
- A synced `weekly_reviews` table
- An owner-parameterised figures function and RPC
- The `weekly-summary` job and push kind
- The `weekly-summary` AI function
- The device rules
- The four-step screen
- The Today banner, the List row, the Reports count and the Account setting
- Production and iPhone checks

**Out of scope:**
- Auto-approving or nagging
- Stuck-task decisions (S-21)
- Planned-but-missed undated tasks
- Chronic tasks not postponed that week
- AI-ranked wins
- AI text in the push
- Editing or regenerating a summary
- Backfill

## Architecture / Approach

1. **The figures.** `sync.week_review_figures(owner, week)` is the single source of the week's figures. It follows the same "done" and postpone rules as `report_summary`, and gives the wins order, the quadrant at completion and the slipped list.
2. **The job.** A 5-minute pg_cron job fills the week's row at the owner's moment and claims one `weekly_summary` push, which `send-reminders` words from the figures. It then posts to the `weekly-summary` function, which writes the AI text from the stored figures.
3. **The device.** The device syncs the rows and works out the week, the slipped list (mirrored from SQL by identically named tests), the headline and the banner. The screen reads live wins online and the snapshot offline. It embeds `WeekPlanView`, which gets a new `onApproved` callback.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Server | Settings, table and sync, figures and RPC, job, push kind, pgTAP | Redefining `apply_changes` / `apply_setting_change` without dropping a branch |
| 2. AI function | `weekly-summary` sweep and Retry, Deno tests | Vague or invented text; keep the prompt tied to the figures |
| 3. Device rules | Entities, `weekly-review.ts`, API, unit tests | SQL and TS slipped rules drifting apart |
| 4. Screens | Four-step review, entry points, Account setting | A long screen at phone width |
| 5. Production | Deploy, Vault secret, real iPhone push | First real Sunday run |

**Prerequisites:**
- S-09, S-26, S-22 and S-11 are archived.
- Push already works on the iPhone (S-10).
- Production deploys of migrations and functions need the owner's yes.

**Estimated effort:** about 3–4 sessions across 5 phases.

## Open Risks & Assumptions

- **The summary text can lag behind the screen.** The text is a snapshot as of the summary moment. Completions on Sunday evening after it show in the live wins but not in the text, which is labelled "as of Sun 18:00".
- **Undo doesn't reopen the review.** Undoing the week-plan approval leaves the review finished.
- **The first summary may be thin.** The first week after release has little history, so its summary may say little.
- **The device clock must match the settings time zone.** The device's "which week" uses the settings time zone, the same risk as in S-22 and S-26.

## Success Criteria (Summary)

- One push arrives at the set time with correct figures, and the review opens from it.
- The owner can go from Summary to an approved next week in under 5 minutes.
- Skipped weeks break nothing, and Reports shows how many weeks were reviewed.
