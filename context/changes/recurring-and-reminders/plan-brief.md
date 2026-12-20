# Recurring Tasks and Reminders — Plan Brief

> Full plan: `context/changes/recurring-and-reminders/plan.md`

## What & Why

Roadmap S-10 / FR-012: the owner can make tasks repeat, and get reminders that notify on the iPhone Home Screen app and on desktop browsers. About 40% of the open TickTick tasks waiting to be imported repeat. Reminders are a trust feature: one missed reminder and the owner goes back to the old app. So delivery runs through a monitored job, and a "Due now" list in the app is the fallback.

## Starting Point

- **Nothing exists yet.** There are no repeat rules, no reminders and no notification code. The service worker only handles caching.
- **Tasks:** each task has one due/start date pair, and completing a task only sets `completed_at`.
- **Jobs:** they run on pg_cron, with the `job_runs` and `JOBS` health checks in place.
- **Roll-over and postponements:** the hourly roll-over and the postponement trigger already exist, and repeats must work alongside them.
- **Time zone:** `owner_settings.time_zone` exists, but the app can't see or change it.

## Desired End State

- **Turning on notifications.** On each device, the owner taps "Turn on reminders"; Account lists the devices and has "Send test".
- **Reminders.** A task can carry up to 3, set relative to its due date. Each fires once, on every device, and tapping it opens the task. Today shows a "Due now" strip of fired reminders.
- **Repeats.** A task can repeat daily, every weekday, on chosen weekdays, monthly or yearly, each "every N", with an optional end date, counted from the due date or from completion. Completing it creates the next copy at once, even offline, and Undo reverses it.
- **Quick add** understands "every Monday" and "remind 15m".
- **Calendar** shows upcoming repeats faintly.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Order of work | Notifications first, ending with a test notification on the owner's iPhone | EU delivery and the Deno sending library are the two unknowns; find out on day one. |
| Repeat counted from | Per task: due date (default) or completion | Matches TickTick, so the import maps 1:1. |
| Completed late | Next copy on the next future occurrence | Completing late never creates another overdue copy (as Todoist does). |
| Missed repeating task | Rolls over and counts as a postponement (no change) | Keeps "every roll-over counts" from FR-024; no special case. |
| Next occurrence | New task row, created on the device in the same step as the completion | Keeps the completion history true and works offline; a new row never triggers the postponement count. |
| Two devices complete offline | `repeat_of`, unique among live rows; the server refuses the duplicate quietly | Exactly one next copy, without blocking sync. |
| Rule format | A subset of RRULE (FREQ/INTERVAL/BYDAY/BYMONTHDAY/UNTIL) with an anchor, computed by our own module | Fits the TickTick import; no library or Temporal polyfill. |
| Reminders on a task with no due time | On the day or N days before, at a chosen time (default 09:00) | Predictable; most imported tasks have no time. |
| Reminders on a timed task | Presets: at the time, 5/15/30 min, 1 h or 1 day before; up to 3 | Covers both a heads-up and an on-time nudge; they move with the due date. |
| Time zone | `owner_settings.time_zone`; the app offers to update it from the device | One clock for reminders, the roll-over and the AI; handles travel. |
| Devices | Every subscribed device | "iPhone and web" in FR-012. |
| Fallback | "Due now" strip on Today | A reminder is never only a notification. |
| AI and repeats | The capture parser counts as the owner's input; the AI never sets them (server refuses) | Fast capture without the AI overwriting the owner's rules. |
| Future occurrences | Calendar only, read-only; not in the week or day plan | Shows what's coming without fake tasks in planning. |

## Scope

**In scope:**
- Notification channel: VAPID keys, a `push_subscriptions` table, service worker push and click handlers, the Account device list, and Send test.
- Reminders field, a minute job written in SQL, a `reminder_sends` ledger, the `send-reminders` function, the `reminders` entry in `JOBS`, the "Due now" strip, and time zone sync.
- Repeat fields, the recurrence module, creating the next copy with Undo, and the editor fields.
- The capture parser phrases, and Calendar occurrences.

**Out of scope:** AI-set repeats; spawning a copy when the future AI-tools API completes a task; COUNT, "2nd Tuesday" and exceptions; snooze actions; native iOS notifications; follow-up nudges and the weekly summary (they reuse the channel later); copying attachments.

## Architecture / Approach

- **Reminders are relative to the due date**, so roll-over and Move to… carry them along. One pure rule (in TS for the device, in SQL for the server, checked against shared cases) turns them into moments.
- **The minute job and the sender.** A pg_cron job runs every minute in pure SQL. It claims due moments into `reminder_sends` (unique per task and moment) and calls `send-reminders` only when it claimed something. The function sends a Declarative Web Push payload to each subscription and drops dead subscriptions (404/410).
- **Repeats** use an RRULE string with an anchor date. Completing a task creates the next copy in the same outbox step as the completion.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Notifications to devices | Turn on, device list, Send test working on the iPhone in production | EU push or the sending library fails → re-plan with "Due now" as the main channel |
| 2. Reminders | Reminder field, minute job, sender, "Due now", time zone | TS and SQL disagree on a moment; duplicate or missed sends |
| 3. Repeating tasks | Rules, next copy on completion, Undo, editor | Duplicate copies from offline devices; anchor drift |
| 4. Quick add and Calendar | "every …" / "remind …" phrases; faint occurrences | Parser regressions on existing date phrases |
| 5. Production and iPhone checks | Everything live, EU answer recorded | Operational steps (secrets, Vault URL) |

**Prerequisites:** S-02 and F-03 (done). The owner generates the VAPID keys and sets the secrets; each push of a migration or function to production needs the owner's explicit yes.
**Estimated effort:** about 4–5 sessions across 5 phases.

## Open Risks & Assumptions

- **EU delivery is unverified** until Phase 1's iPhone test. If it fails, the "Due now" strip becomes the main channel on the iPhone.
- **The Web Crypto push library** (`@pushforge/builder`, falling back to `@negrel/webpush`) is unproven on Supabase's edge runtime, so Phase 1 starts with a short trial run.
- **Focus modes on iOS** can hold back web notifications, and web push has no level that breaks through Focus.
- **Postpone counts reset with each copy.** They are kept per task row, so a daily task you often skip does not build up a "chronic" mark across copies.

## Success Criteria (Summary)

- A reminder arrives once, on time, on the iPhone and on the desktop; if notifications are off, it shows in "Due now".
- Completing a repeating task always produces exactly one correct next copy, and Undo reverses it.
- A stalled or failing reminder sender shows up as a job warning.
