---
project: "Task Manager"
version: 1
status: active
created: 2026-12-13
updated: 2026-12-23
prd_version: 1
main_goal: quality
top_blocker: none
milestone_id: kairos-daily-driver
milestone_seq: 1
milestone_status: open
---

# Roadmap: Task Manager (Kairos)

> Derived from `context/foundation/prd.md` (v1) + `tech-stack.md` + `infrastructure.md` + auto-researched codebase baseline.
> Edit-in-place; archive when superseded.
> Slices below are listed in dependency order. The "At a glance" table is the index.

## Milestone

**M-1: Kairos as the daily driver** — Status: open

- **Intent:** Deliver every capability the owner requires before switching from the current task app, so Kairos can run the owner's whole day and the current app can be cancelled.
- **Source materials:** `context/foundation/prd.md` (v1), with `context/foundation/tech-stack.md` and `context/foundation/infrastructure.md` informing Foundations.
- **Done when:** every F-NN and S-NN below is `done`, and the PRD's primary success criterion holds: 2 consecutive weeks running every day from Kairos without opening the current task app.
- **Scope anchors:** all must-have requirements FR-001, FR-003–FR-017, FR-019–FR-033, FR-035–FR-038, and US-01. Nice-to-haves FR-002, FR-018 and FR-034 are Parked.
- **Platform constraint:** Supabase stays on the Free plan (owner decision, 2026-12-15). Every slice is planned within its limits — see `infrastructure.md` § Supabase plan: Free.

## Vision recap

A long-time power user of a conventional task app spends too much effort capturing and placing tasks by hand; on busy days tasks go unrecorded, and delegated and meeting-born tasks slip without follow-up. Kairos's rule is that the app decides what the owner should do and when, based on priority — capturing from everywhere, sorting with confidence, planning the day and week, and chasing what others owe, while the owner approves.

## North star

**S-05: Owner opens Kairos in the morning and approves an AI-built plan for the day** — the north star is the smallest end-to-end flow whose success proves the core product idea, so it is placed as early as its prerequisites allow; with a quality-first goal, it is also where the guardrails (nothing lost, manual choices respected, every AI move explained) are proven together for the first time.

## At a glance

| ID   | Change ID                    | Outcome (user can …)                                                  | Prerequisites  | PRD refs                         | Status   |
| ---- | ---------------------------- | --------------------------------------------------------------------- | -------------- | -------------------------------- | -------- |
| F-01 | web-app-delivery-pipeline    | (foundation) every merge reaches the owner's iPhone Home Screen app, checked by lint + typecheck | — | NFR (offline, iPhone), infrastructure.md | done |
| F-02 | owner-sign-in                | (foundation) only the owner can sign in and reach their data          | —              | Access Control, NFR (biometric unlock) | done |
| F-03 | job-heartbeat-and-backup     | (foundation) scheduled jobs report a heartbeat; nightly backup is the first one | F-02 | Guardrails (no task lost), NFR (export) | done        |
| S-01 | instant-quick-capture        | capture a task in one line, offline too, and see it in Today and List  | F-01, F-02     | FR-001, FR-020                   | done        |
| S-02 | organise-tasks               | organise tasks in folders, lists, tags, subtasks, checklists and dates | S-01           | FR-011                           | done        |
| S-03 | import-active-tasks          | import lists, tags and active tasks from the current task app          | S-02, F-03     | FR-019                           | built    |
| S-04 | ai-auto-sort                 | have new tasks sorted automatically, confirm unsure ones, undo any AI change | S-02     | FR-007, FR-008                   | done |
| S-05 | ai-day-plan                  | approve an AI-built, re-flowing day plan around meetings read from a calendar screenshot | S-04, F-03 | US-01, FR-021, FR-035 | done |
| S-06 | overdue-replan-and-postpones | see overdue tasks re-placed with a reason and each task's postpone count | S-05         | FR-024, FR-028                   | done |
| S-07 | overload-warning             | be warned when a day or week is overbooked, with deferral suggestions  | S-05           | FR-023                           | done |
| S-08 | calendar-board-matrix-views  | view tasks as Calendar blocks, Kanban and Eisenhower matrix            | S-04           | FR-020                           | done |
| S-09 | ai-week-plan                 | approve an AI plan for next week placed as blocks in the calendar view | S-05, S-08     | FR-022                           | done |
| S-10 | recurring-and-reminders      | set recurring tasks and get reminders on iPhone and web                | S-02, F-03     | FR-012                           | done        |
| S-11 | waiting-for-follow-ups       | track what others owe, get nudged, pick the next follow-up interval    | S-10           | FR-027                           | done        |
| S-12 | meeting-action-items         | get meeting action items as tasks automatically, others' as waiting-for | S-04, S-11    | FR-004                           | done |
| S-13 | email-capture                | turn starred, labelled or forwarded emails into linked tasks           | S-04           | FR-003                           | dropped  |
| S-14 | photo-capture                | capture a photo or screenshot with a note and get a task from it       | S-04           | FR-005                           | done        |
| S-15 | notes-and-attachments        | add notes and attachments to a task                                   | S-02           | FR-013                           | done |
| S-16 | duplicate-merge-suggestions  | confirm AI-suggested merges of the same item from different sources    | S-12, S-14     | FR-006                           | done |
| S-17 | chat-with-tasks              | chat with tasks to ask and change things, also from inside a task      | S-04           | FR-010, FR-038                   | done        |
| S-18 | ai-tool-access               | let the owner's AI tools read, create, update, complete and plan tasks | S-04           | FR-008                           | done        |
| S-19 | learned-estimates            | time a task and see estimates improve from real durations              | S-05           | FR-016, FR-026                   | done        |
| S-20 | ready-by-forecast            | get a ready-by date range with confidence and copy it for a client     | S-19           | FR-025                           | done |
| S-21 | stuck-task-decisions         | decide on a repeatedly postponed task, including an AI breakdown       | S-06           | FR-029, FR-009                   | done        |
| S-22 | wrap-up-and-streaks          | close the day in one tap and keep a plan streak with rest days         | S-06           | FR-030, FR-031                   | done        |
| S-23 | task-search                  | search all tasks                                                       | S-02           | FR-014                           | done |
| S-24 | habits                       | track habits with check-ins and streaks                                | F-01, F-02     | FR-015                           | done |
| S-25 | projects-goals-health        | link projects to goals and see each project's health                   | S-20           | FR-017                           | done |
| S-26 | progress-reports             | see a reporting page with an AI takeaway per section                   | S-06, S-19     | FR-032                           | done        |
| S-27 | weekly-review                | get a weekly summary and finish a guided review by approving next week | S-09, S-26     | FR-033                           | done |
| S-28 | local-recommendations        | get the top 3 researched options for a task that needs outside info    | S-04           | FR-036                           | done |
| S-29 | purchase-options             | pick from proposed product options for a purchase task                 | S-28           | FR-037                           | done |

## Streams

Navigation aid — groups items that share a Prerequisites chain (`→` = depends on the previous item, `+` = independent sibling in the same track). Canonical ordering still lives in the dependency graph below.

| Stream | Theme                       | Chain                                                                  | Note |
| ------ | --------------------------- | ---------------------------------------------------------------------- | ---- |
| A      | Capture-to-plan core        | `F-01` → `S-01` → `S-02` → `S-04` → `S-05` → `S-06` → `S-07` + `S-21` + `S-22` | Reaches the north star first; the quality guardrails are proven here. |
| B      | Data safety, jobs, follow-up | `F-02` → `F-03` → `S-03` → `S-10` → `S-11` → `S-12`                   | Joins Stream A at `S-01` (sign-in) and `S-04` (sorting for meeting items). |
| C      | Views, forecasts, reviews   | `S-08` → `S-09` → `S-19` → `S-20` → `S-25` → `S-26` → `S-27`           | Joins Stream A at `S-04`/`S-05`; needs real usage data, so it follows the core. |
| D      | More capture sources        | `S-14` + `S-15` → `S-16`                                               | Joins Stream A at `S-02`/`S-04`; `S-13` (email forwarding) was dropped 2026-12-23: emails come in as screenshots (`S-14`). |
| E      | AI assistant extras         | `S-17` + `S-18` + `S-23` + `S-24` + `S-28` → `S-29`                    | Mostly independent; good candidates for parallel agent runs. |

## Baseline

What was in place when the roadmap was written, `2026-12-13` (auto-researched + user-confirmed). Kept as the starting point; it is not updated.

**State on 2026-12-19:** F-01–F-03, S-01, S-02, S-04 and S-05 (the north star) are done and archived. S-06 is approved and being built. Production runs the web app on Cloudflare Workers (deployed from `main` by CI) and Supabase Free with all migrations applied; the `ai-sort`, `ai-preview` and `read-calendar` functions are deployed, their keys are set as function secrets, and the `ai_sort` sweep and nightly backup report to `job_runs`.

- **Frontend:** partial — Expo Router app shell with template demo screens (`src/app/index.tsx`, `src/app/explore.tsx`); no Kairos screens yet.
- **Backend / API:** absent — no backend project or functions (planned per tech-stack.md).
- **Data:** absent — no task storage of any kind.
- **Auth:** absent — no sign-in.
- **Deploy / infra:** absent — no hosting config or CI; `app.json` still uses server output (infrastructure.md says switch to single-page output).
- **Observability:** absent — no logging, error tracking or job heartbeat.

## Foundations

### F-01: Web app delivery pipeline

- **Outcome:** (foundation) a merge to `main` passes lint + typecheck and reaches the owner's iPhone as a Home Screen web app; the template demo screens are gone.
- **Change ID:** web-app-delivery-pipeline
- **PRD refs:** NFR (offline, iPhone), infrastructure.md
- **Unlocks:** verification path "every slice is checked on the owner's iPhone Home Screen app" for S-01 onward; S-01, S-24.
- **Prerequisites:** —
- **Parallel with:** F-02
- **Blockers:** —
- **Unknowns:** —
- **Risk:** First because quality-first needs every later slice verified on the real device; the stale-cache blank-screen risk from infrastructure.md must be designed in here, not patched later.
- **Status:** done

### F-02: Owner sign-in

- **Outcome:** (foundation) the owner signs in once per device with biometric unlock, and no one else can reach any data.
- **Change ID:** owner-sign-in
- **PRD refs:** Access Control, NFR (biometric unlock)
- **Unlocks:** S-01 (first stored task), S-24, F-03.
- **Prerequisites:** —
- **Parallel with:** F-01
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Sequenced before any data exists so owner-only access is never retrofitted; sign-in only — no roles, no profiles.
- **Status:** done

### F-03: Job heartbeat and nightly backup

- **Outcome:** (foundation) scheduled jobs record a heartbeat and the app warns when one is late; a nightly backup is the first monitored job.
- **Change ID:** job-heartbeat-and-backup
- **PRD refs:** Guardrails (no task lost), NFR (export)
- **Unlocks:** S-03 (real data imported only once backups run), S-05 (morning plan job), S-10 (reminder jobs); verification path "scheduled jobs can't fail silently".
- **Prerequisites:** F-02
- **Parallel with:** S-01, S-02
- **Blockers:** —
- **Unknowns:** —
- **Risk:** The pre-mortem in infrastructure.md traces silent failures to unmonitored jobs and untested backups; one heartbeat contract and one backup job — not a monitoring platform.
- **Status:** done

## Slices

### S-01: Instant quick capture

- **Outcome:** user can capture a task in one line, typed or dictated, on iPhone and web — offline too — and see it in Today and List.
- **Change ID:** instant-quick-capture
- **PRD refs:** FR-001, FR-020
- **Prerequisites:** F-01, F-02
- **Parallel with:** F-03
- **Blockers:** —
- **Unknowns:** —
- **Risk:** The "no task silently lost" guardrail lives or dies here; the offline queue and its unsynced indicator are part of this slice, not a later add-on.
- **Status:** done

### S-02: Organise tasks

- **Outcome:** user can organise tasks in folders, lists and tags, with subtasks, checklists and all-day or timed dates with a duration, under one Eisenhower-based priority model.
- **Change ID:** organise-tasks
- **PRD refs:** FR-011
- **Prerequisites:** S-01
- **Parallel with:** F-03
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Sets the single priority model (quadrant from importance + urgency) every planner reads; getting it wrong ripples into S-04 and S-05.
- **Status:** done

### S-03: Import active tasks

- **Outcome:** user can import lists, tags and all active tasks from the current task app.
- **Change ID:** import-active-tasks
- **PRD refs:** FR-019
- **Prerequisites:** S-02, F-03
- **Parallel with:** S-04, S-10, S-15, S-23, S-24
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Brings in years of real commitments, so it waits for backups (F-03); completed history is deliberately not imported. Free plan: the larger task count makes full refetches costly against the 5 GB/month egress, so sync moves to incremental fetch (changes since the last sync) before or with this slice.
- **Deferred (owner, 2026-12-15):** import last, once the rest of the app is built (recurrence, notes, AI sorting), so TickTick data lands in its final shape. Decided already: task notes are kept as notes text with `- [ ]` lines as checklists; TickTick "note" items (some hold credentials) and the 💼WORK MEETINGS list (calendar copies; meetings come from screenshots, FR-035) are not imported. Still open when planned: the import source (backup file vs API vs one-off). Sizing on 2026-12-15: ~135 open items in 4 lists, 10 tags, no folders; ~40% recurring. Sync is ready for it: incremental keyset fetch and batched sends (review fixes F2/F4).
- **Re-check after import (S-25 review F3):** Today recomputes every project's health each minute, at about open tasks × project tasks, and the project's Add tasks filter re-normalises every title on each keystroke. With the imported tasks, check that Today and Add tasks stay smooth. If not, work out each task's quadrant once per forecast context and memoise the filter.
- **Built (2026-12-25, change `ticktick-style-rework`):** the owner asked for the import now, to see the real workload in Kairos. Source: the TickTick backup file (.csv), picked in Settings → Import from TickTick, with a per-list preview, re-import that adds only new tasks, and Undo import. See `context/changes/ticktick-style-rework/change.md`.
- **Status:** built

### S-04: AI auto-sort with confidence

- **Outcome:** user can have every new task assigned a list, tags, keywords and quadrant automatically, confirm unsure ones in one tap, and undo any AI change from its logged before/after.
- **Change ID:** ai-auto-sort
- **PRD refs:** FR-007, FR-008
- **Prerequisites:** S-02
- **Parallel with:** S-03, S-10, S-15, S-23, S-24
- **Blockers:** —
- **Unknowns:** — (resolved: Jev is TypeSafe AI's fast confidence-scored model)
- **Risk:** First AI writer, so the AI change log, undo and "never override manual choices" rules are established here for every later AI feature.
- **Status:** done

### S-05: AI day plan (north star)

- **Outcome:** user can open Kairos in the morning, see today's plan ordered by priority with time slots around meetings read from a calendar screenshot, approve or adjust it, and have it re-flow as the day changes.
- **Change ID:** ai-day-plan
- **PRD refs:** US-01, FR-021, FR-035
- **Prerequisites:** S-04, F-03
- **Parallel with:** S-08, S-13, S-14, S-17, S-18, S-28
- **Blockers:** —
- **Unknowns:** — (resolved: working hours and best hours are owner settings on the Today screen, synced across devices)
- **Risk:** Proves the core rule end to end; placed right after sorting so the planner works on real, sorted tasks rather than a stub. Free plan: calendar screenshots are compressed on the device before upload (1 GB storage), and the morning job runs as an Edge Function or pg_cron job within Free's limits, recording `job_runs`.
- **Progress (2026-12-19):** deployed to production; iPhone checks passed except "daily planning under 5 minutes", which needs a real morning. Fixes found on the iPhone and deployed: times typed without a colon, and screenshot meetings saved on the date the image shows.
- **Status:** done

### S-06: Overdue re-planning and postpone count

- **Outcome:** user can see overdue tasks re-placed automatically with a one-line reason, and each task's postpone count, days slipped and chronic marker.
- **Change ID:** overdue-replan-and-postpones
- **PRD refs:** FR-024, FR-028
- **Prerequisites:** S-05
- **Parallel with:** S-07, S-08, S-19
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Auto-moves must count as postponements, or the motivation features downstream measure nothing.
- **Status:** done

### S-07: Overload warning

- **Outcome:** user can be warned when a day or week holds more work than available hours, with concrete suggestions of what to defer.
- **Change ID:** overload-warning
- **PRD refs:** FR-023
- **Prerequisites:** S-05
- **Parallel with:** S-06, S-08, S-19
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Early estimates are guesses (no imported history), so warnings must not cry wolf before S-19 improves them.
- **Status:** done

### S-08: Calendar, Kanban and Eisenhower views

- **Outcome:** user can view tasks as time blocks in the in-app calendar, as a Kanban board, and as an Eisenhower matrix.
- **Change ID:** calendar-board-matrix-views
- **PRD refs:** FR-020
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-13, S-14
- **Blockers:** —
- **Unknowns:**
  - Do both web and iPhone need all five views? (PRD Open Question 2) — Owner: user. Block: no.
- **Risk:** Views read existing data only; kept out of the north-star path so the plan isn't gated on layout work.
- **Status:** done

### S-09: AI week plan

- **Outcome:** user can get an AI plan for next week placed as blocks in the in-app calendar by priority, and approve it.
- **Change ID:** ai-week-plan
- **PRD refs:** FR-022
- **Prerequisites:** S-05, S-08
- **Parallel with:** S-06, S-19
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Reuses the day planner's rules over a week; no external calendar is ever touched (Non-Goals).
- **Status:** done

### S-10: Recurring tasks and reminders

- **Outcome:** user can set recurring tasks and get reminders that notify on iPhone and web.
- **Change ID:** recurring-and-reminders
- **PRD refs:** FR-012
- **Prerequisites:** S-02, F-03
- **Parallel with:** S-03, S-04
- **Blockers:** —
- **Unknowns:**
  - ~~Do notifications reach the owner's Home Screen web app on iPhone in the EU?~~ Resolved 2026-12-20: yes (question 6).
- **Risk:** Reminder reliability is a trust breaker; delivered through monitored jobs (F-03) so a silent failure shows up.
- **Status:** done

### S-11: Waiting-for follow-ups

- **Outcome:** user can track tasks others owe them, get nudged when follow-up is due, and choose the next follow-up interval (e.g. 2 / 3 / 7 days).
- **Change ID:** waiting-for-follow-ups
- **PRD refs:** FR-027
- **Prerequisites:** S-10
- **Parallel with:** S-05, S-08
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Primary success criterion "no follow-up slips unnoticed"; built before meeting import so items owed by others have a home.
- **Status:** done

### S-12: Meeting action items

- **Outcome:** user can have action items from the meeting-notes tool become tasks automatically, with items owed by others becoming waiting-for tasks.
- **Change ID:** meeting-action-items
- **PRD refs:** FR-004
- **Prerequisites:** S-04, S-11
- **Parallel with:** S-13, S-14
- **Blockers:** —
- **Unknowns:**
  - ~~How does the app read meeting notes and action items from the meeting-notes tool reliably? (PRD Open Question 3)~~ Resolved 2026-12-20: Wispr Flow's MCP server, polled from a Supabase Edge Function; pasted notes as fallback.
- **Risk:** Highest-value capture source and the least certain integration; blocked until an access path is confirmed.
- **Status:** done

### S-13: Email capture

- **Outcome:** user can turn starred, labelled or forwarded emails into tasks linked back to the email.
- **Change ID:** email-capture
- **PRD refs:** FR-003
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-12, S-14
- **Blockers:** —
- **Unknowns:** —
- **Risk:** —
- **Status:** dropped
- **Dropped 2026-12-23:** the owner chose screenshots of emails (S-14) over forwarding. Forwarding needed either the owner's portfolio domain moved to Cloudflare (not wanted for Kairos), a separate paid domain, or a Gmail alias read by a script; mailbox access was ruled out earlier. A built but unmerged branch (phases 1–5) was deleted; nothing reached production.

### S-14: Photo capture

- **Outcome:** user can capture a photo or screenshot with a note and get a task built from its content.
- **Change ID:** photo-capture
- **PRD refs:** FR-005
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-12, S-13
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Shares image reading with S-05's calendar screenshots; whichever lands first sets the pattern. Free plan: images are resized and compressed on the device (1 GB storage, 50 MB per upload).
- **Status:** done

### S-15: Notes and attachments

- **Outcome:** user can add notes and attachments to a task.
- **Change ID:** notes-and-attachments
- **PRD refs:** FR-013
- **Prerequisites:** S-02
- **Parallel with:** S-03, S-04, S-23
- **Blockers:** —
- **Unknowns:** —
- **Risk:** First file storage; originals stay attached and private per the NFRs. Free plan: 1 GB total and 50 MB per file — compress images, reject oversize files with a clear message, and show storage used.
- **Status:** done

### S-16: Duplicate merge suggestions

- **Outcome:** user can confirm AI-suggested merges when the same item arrives from different sources; nothing merges silently.
- **Change ID:** duplicate-merge-suggestions
- **PRD refs:** FR-006
- **Prerequisites:** S-12, S-14 (meetings and screenshots are the automatic sources since S-13 was dropped)
- **Parallel with:** —
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Only meaningful once at least two automatic sources exist; a wrong silent merge would break the "nothing lost" guardrail.
- **Status:** done

### S-17: Chat with tasks

- **Outcome:** user can chat with their tasks — ask questions and request changes to one task or a group — including from inside a task with its research results in context.
- **Change ID:** chat-with-tasks
- **PRD refs:** FR-010, FR-038
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-18, S-28
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Changes made through chat go through the same change log and undo as S-04; ambiguous references must trigger a question, not a guess.
- **Status:** done

### S-18: AI tool access

- **Outcome:** user can let their own AI tools read, create, update, complete and plan tasks on their behalf, with every change logged and undoable.
- **Change ID:** ai-tool-access
- **PRD refs:** FR-008
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-17
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Opens the data to outside agents; relies on S-04's change log so a misbehaving tool can be rolled back.
- **Status:** done

### S-19: Learned estimates

- **Outcome:** user can time work on a task (or answer "how long did this take?" in one tap) and see estimates improve from real durations.
- **Change ID:** learned-estimates
- **PRD refs:** FR-016, FR-026
- **Prerequisites:** S-05
- **Parallel with:** S-06, S-07, S-09
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Data starts at zero (active-only import), so it ships soon after the north star to start collecting durations.
- **Status:** done

### S-20: Ready-by forecast

- **Outcome:** user can get an effort estimate and a ready-by date range with confidence for a task, copy it as text for a client, and be warned when a shared date is at risk.
- **Change ID:** ready-by-forecast
- **PRD refs:** FR-025
- **Prerequisites:** S-19
- **Parallel with:** S-21, S-22
- **Blockers:** —
- **Unknowns:** —
- **Risk:** A forecast sent to a client becomes a commitment; ranges and at-risk warnings depend on estimates having real data.
- **Status:** done

### S-21: Stuck-task decisions

- **Outcome:** user is prompted after about 3 postponements to break the task down (as an editable AI proposal), hand it off, book a slot or delete it.
- **Change ID:** stuck-task-decisions
- **PRD refs:** FR-029, FR-009
- **Prerequisites:** S-06
- **Parallel with:** S-20, S-22
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Needs honest postpone counts from S-06; the breakdown is a proposal the owner edits, never saved silently.
- **Status:** done

### S-22: Wrap-up and streaks

- **Outcome:** user can close the day in one tap (done vs moved to tomorrow, safe to skip) and keep a plan streak that tolerates rest days.
- **Change ID:** wrap-up-and-streaks
- **PRD refs:** FR-030, FR-031
- **Prerequisites:** S-06
- **Parallel with:** S-20, S-21
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Streak definition (all Q1 + ≥ 80% of plan) depends on the plan and postpone data from S-05/S-06.
- **Status:** done

### S-23: Task search

- **Outcome:** user can search all tasks.
- **Change ID:** task-search
- **PRD refs:** FR-014
- **Prerequisites:** S-02
- **Parallel with:** S-03, S-04, S-15
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Low risk; independent once tasks are organised.
- **Status:** done

### S-24: Habits

- **Outcome:** user can track habits with check-ins and streaks.
- **Change ID:** habits
- **PRD refs:** FR-015
- **Prerequisites:** F-01, F-02
- **Parallel with:** S-01, S-02, S-03, S-04
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Independent of the task engine; a good parallel run that doesn't touch the core path.
- **Status:** done

### S-25: Projects, goals and health

- **Outcome:** user can link tasks to projects and projects to goals, and see each project as on track, at risk (forecast misses its deadline) or stalled (14 days without a completed task).
- **Change ID:** projects-goals-health
- **PRD refs:** FR-017
- **Prerequisites:** S-20
- **Parallel with:** S-26
- **Blockers:** —
- **Unknowns:** —
- **Risk:** "At risk" needs the forecast from S-20, so it follows it rather than shipping a health label without a basis.
- **Status:** done

### S-26: Progress reports

- **Outcome:** user can see a reporting page — completion, planned vs done, postpones, estimate accuracy, by list and project — with one AI-written takeaway per section.
- **Change ID:** progress-reports
- **PRD refs:** FR-032
- **Prerequisites:** S-06, S-19
- **Parallel with:** S-25
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Starts empty by design (active-only import); placed late so it has weeks of real data to report.
- **Status:** done

### S-27: Weekly review

- **Outcome:** user receives a weekly summary at a set time and completes a guided review — wins, slipped tasks — ending in approving next week's plan.
- **Change ID:** weekly-review
- **PRD refs:** FR-033
- **Prerequisites:** S-09, S-26
- **Parallel with:** —
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Composes the week plan and reports; last in its stream because it depends on both.
- **Status:** done

### S-28: Local recommendations

- **Outcome:** user can get the top 3 researched options, near their home location, for a task that needs outside information, or request research on any task.
- **Change ID:** local-recommendations
- **PRD refs:** FR-036
- **Prerequisites:** S-04
- **Parallel with:** S-05, S-17
- **Blockers:** —
- **Unknowns:**
  - ~~What makes an option "top" — rating, distance, price, availability? (PRD Open Question 5)~~ Resolved 2026-12-22 (S-28 planning): balanced ranking — rating weighted by review count, then distance, then availability — with a one-line reason per pick; products are distinct models, each with its best-priced shop.
- **Risk:** Researches only tasks that need it, to avoid noise and cost; never acts outside the app.
- **Status:** done

### S-29: Purchase options

- **Outcome:** user can pick from proposed product options (price, shop, reviews, link) for a purchase task and complete the order themselves.
- **Change ID:** purchase-options
- **PRD refs:** FR-037
- **Prerequisites:** S-28
- **Parallel with:** S-17
- **Blockers:** —
- **Unknowns:** —
- **Risk:** Reuses S-28's research; the app never places orders or pays (Non-Goals).
- **Delivered by:** `local-recommendations`, built together with S-28 at the owner's request (2026-12-22); closed with that change's archive (2026-12-22).
- **Status:** done

## Backlog Handoff

"Ready for `/10x-plan`" updated 2026-12-23: `yes` = every prerequisite is done and nothing blocks it.

| Roadmap ID | Change ID                    | Suggested issue title                                     | Ready for `/10x-plan` | Notes |
| ---------- | ---------------------------- | --------------------------------------------------------- | --------------------- | ----- |
| F-01       | web-app-delivery-pipeline    | Ship Kairos as a Home Screen web app with a CI gate       | done                  | Archived 2026-12-14 |
| F-02       | owner-sign-in                | Owner-only sign-in with biometric unlock                  | done                  | Archived 2026-12-14 |
| F-03       | job-heartbeat-and-backup     | Job heartbeat and nightly backup                          | done                  | Archived 2026-12-15 |
| S-01       | instant-quick-capture        | Instant one-line capture, offline, in Today and List      | done                  | Archived 2026-12-15 |
| S-02       | organise-tasks               | Folders, lists, tags, subtasks, checklists, dates         | done                  | Archived 2026-12-15 |
| S-03       | import-active-tasks          | Import active tasks from the current task app             | no                    | Deferred by the owner: import last |
| S-04       | ai-auto-sort                 | AI auto-sort with confidence, change log and undo         | done                  | Archived 2026-12-19 |
| S-05       | ai-day-plan                  | AI morning day plan around meetings (north star)          | done                  | Archived 2026-12-19 |
| S-06       | overdue-replan-and-postpones | Auto re-plan overdue tasks and count postponements        | done                  | Archived 2026-12-20 |
| S-07       | overload-warning             | Warn when a day or week is overbooked                     | done                  | Archived 2026-12-20 |
| S-08       | calendar-board-matrix-views  | Calendar, Kanban and Eisenhower views                     | done                  | Archived 2026-12-20 |
| S-09       | ai-week-plan                 | AI plan for next week in the calendar view                | done                  | Archived 2026-12-20 |
| S-10       | recurring-and-reminders      | Recurring tasks and reminders on iPhone and web           | done                  | Archived 2026-12-20 |
| S-11       | waiting-for-follow-ups       | Waiting-for tracking with follow-up nudges                | done                  | Archived 2026-12-20 |
| S-12       | meeting-action-items         | Meeting action items become tasks automatically           | done                  | Archived 2026-12-20 |
| S-13       | email-capture                | Turn emails into linked tasks                             | no                    | Dropped 2026-12-23: emails via screenshots (S-14) |
| S-14       | photo-capture                | Photo or screenshot to task                               | yes                   | Run `/10x-plan photo-capture` |
| S-15       | notes-and-attachments        | Notes and attachments on tasks                            | done                  | Archived 2026-12-23 |
| S-16       | duplicate-merge-suggestions  | Suggested merges for duplicate captures                   | yes                   | Sources: meetings (S-12) and screenshots (S-14) |
| S-17       | chat-with-tasks              | Chat with tasks, also from inside a task                  | done                  | Archived 2026-12-23 |
| S-18       | ai-tool-access               | Access for the owner's AI tools with change log           | done                  | Archived 2026-12-23 |
| S-19       | learned-estimates            | Task timer and learned estimates                          | done                  | Archived 2026-12-21 |
| S-20       | ready-by-forecast            | Ready-by forecast with shareable text                     | done                  | Archived 2026-12-21 |
| S-21       | stuck-task-decisions         | Stuck-task decisions with AI breakdown                    | done                  | Archived 2026-12-22 |
| S-22       | wrap-up-and-streaks          | End-of-day wrap-up and plan streaks                       | done                  | Archived 2026-12-21 |
| S-23       | task-search                  | Search all tasks                                          | done                  | Archived 2026-12-22 |
| S-24       | habits                       | Habits with check-ins and streaks                         | done                  | Archived 2026-12-23 |
| S-25       | projects-goals-health        | Projects, goals and project health                        | done                  | Archived 2026-12-21 |
| S-26       | progress-reports             | Reporting page with AI takeaways                          | done                  | Archived 2026-12-21 |
| S-27       | weekly-review                | Weekly summary and guided review                          | done                  | Archived 2026-12-23 (check 5.7, first real Sunday summary, still open) |
| S-28       | local-recommendations        | Top-3 local recommendations for a task                    | done                  | Archived 2026-12-22 |
| S-29       | purchase-options             | Product options for purchase tasks                        | done                  | Archived 2026-12-22 with `local-recommendations` |

## Open Roadmap Questions

1. ~~**Which AI model is "JEV"?**~~ Resolved 2026-12-19: Jev from TypeSafe AI (sorting, S-04).
2. **Do both web and iPhone need all five views?** iPhone app is primary, with a web version. — Owner: user. Block: S-08 (non-blocking).
3. ~~**Meeting-notes access path:** how the app reads meeting notes and action items from the meeting-notes tool reliably.~~ Resolved 2026-12-20: Wispr Flow's MCP server, polled every 10 minutes by a Supabase Edge Function; pasted notes as the fallback (S-12).
4. ~~**Email capture mechanism:** star vs. label vs. forward, and what level of mailbox access that requires for a single private user.~~ Resolved 2026-12-23: none. The owner captures emails as screenshots (S-14); S-13 is dropped and S-16 no longer waits on it.
5. ~~**What makes a recommendation "top"?**~~ Resolved 2026-12-22: rating weighted by review count, then distance, then availability, with a one-line reason per pick; products are distinct models, each with its best-priced shop (S-28, S-29).
6. ~~**Do notifications reach a Home Screen web app on the owner's iPhone in the EU?**~~ Resolved 2026-12-20: yes. Test and real reminders arrived on the owner's iPhone Home Screen app (S-10).
7. ~~**Backend plan for a daily driver:**~~ Resolved 2026-12-15: Supabase Free plus the nightly Pi backup (infrastructure.md).

## Parked

- **Email forwarding to Kairos (S-13, FR-003)** — Why parked: dropped 2026-12-23 by the owner; screenshots of emails (S-14) cover it. Revisit only with a free way to receive mail that doesn't touch the owner's portfolio domain.
- **Capture from the iPhone share menu, voice assistant or home-screen widget (FR-002)** — Why parked: nice-to-have; quick add is enough (PRD challenge round). Needs a native build.
- **Templates for tasks and projects (FR-018)** — Why parked: nice-to-have, after switch day.
- **Saved filters / smart lists (FR-034)** — Why parked: nice-to-have; AI planning makes them less needed.
- **Native iPhone app** — Why parked: tech-stack.md ships a Home Screen web app first; native comes with the parked widgets and share menu.
- **External calendar connection** — Why parked: PRD Non-Goals (work calendar cannot be connected).
- **Completed-history import** — Why parked: PRD Non-Goals.
- **Acting outside the app (sending, ordering, paying)** — Why parked: PRD Non-Goals.
- **Team or sharing features; Android or desktop apps; custom AI model training** — Why parked: PRD Non-Goals.
- **Full offline mode, public App Store release, enterprise compliance, pixel-perfect clone** — Why parked: PRD Non-Goals (non-functional).

## Milestone History

## Done

- **F-01: (foundation) a merge to `main` passes lint + typecheck and reaches the owner's iPhone as a Home Screen web app; the template demo screens are gone.** — Archived 2026-12-14 → `context/archive/2026-12-13-web-app-delivery-pipeline/`. Lesson: —.
- **F-02: (foundation) the owner signs in once per device with biometric unlock, and no one else can reach any data.** — Archived 2026-12-14 → `context/archive/2026-12-13-owner-sign-in/`. Lesson: —.
- **S-01: user can capture a task in one line, typed or dictated, on iPhone and web — offline too — and see it in Today and List.** — Archived 2026-12-15 → `context/archive/2026-12-14-instant-quick-capture/`. Lesson: —.
- **F-03: (foundation) scheduled jobs record a heartbeat and the app warns when one is late; a nightly backup is the first monitored job.** — Archived 2026-12-15 → `context/archive/2026-12-14-job-heartbeat-and-backup/`. Lesson: —.
- **S-02: user can organise tasks in folders, lists and tags, with subtasks, checklists and all-day or timed dates with a duration, under one Eisenhower-based priority model.** — Archived 2026-12-15 → `context/archive/2026-12-15-organise-tasks/`. Lesson: —.
- **S-04: user can have every new task assigned a list, tags, keywords and quadrant automatically, confirm unsure ones in one tap, and undo any AI change from its logged before/after.** — Archived 2026-12-19 → `context/archive/2026-12-15-ai-auto-sort/`. Lesson: —.
- **S-05: user can open Kairos in the morning, see today's plan ordered by priority with time slots around meetings read from a calendar screenshot, approve or adjust it, and have it re-flow as the day changes.** — Archived 2026-12-19 → `context/archive/2026-12-18-ai-day-plan/`. Lesson: —.
- **S-06: user can see overdue tasks re-placed automatically with a one-line reason, and each task's postpone count, days slipped and chronic marker.** — Archived 2026-12-20 → `context/archive/2026-12-19-overdue-replan-and-postpones/`. Lesson: —.
- **S-07: user can be warned when a day or week holds more work than available hours, with concrete suggestions of what to defer.** — Archived 2026-12-20 → `context/archive/2026-12-19-overload-warning/`. Lesson: —.
- **S-08: user can view tasks as time blocks in the in-app calendar, as a Kanban board, and as an Eisenhower matrix.** — Archived 2026-12-20 → `context/archive/2026-12-20-calendar-board-matrix-views/`. Lesson: —.
- **S-09: user can get an AI plan for next week placed as blocks in the in-app calendar by priority, and approve it.** — Archived 2026-12-20 → `context/archive/2026-12-20-ai-week-plan/`. Lesson: —.
- **S-10: user can set recurring tasks and get reminders that notify on iPhone and web.** — Archived 2026-12-20 → `context/archive/2026-12-20-recurring-and-reminders/`. Lesson: —.
- **S-11: user can track tasks others owe them, get nudged when follow-up is due, and choose the next follow-up interval (e.g. 2 / 3 / 7 days).** — Archived 2026-12-20 → `context/archive/2026-12-20-waiting-for-follow-ups/`. Lesson: —.
- **S-12: user can have action items from the meeting-notes tool become tasks automatically, with items owed by others becoming waiting-for tasks.** — Archived 2026-12-20 → `context/archive/2026-12-20-meeting-action-items/`. Lesson: —.
- **S-19: user can time work on a task (or answer "how long did this take?" in one tap) and see estimates improve from real durations.** — Archived 2026-12-21 → `context/archive/2026-12-21-learned-estimates/`. Lesson: —.
- **S-22: user can close the day in one tap (done vs moved to tomorrow, safe to skip) and keep a plan streak that tolerates rest days.** — Archived 2026-12-21 → `context/archive/2026-12-21-wrap-up-and-streaks/`. Lesson: —.
- **S-20: user can get an effort estimate and a ready-by date range with confidence for a task, copy it as text for a client, and be warned when a shared date is at risk.** — Archived 2026-12-21 → `context/archive/2026-12-21-ready-by-forecast/`. Lesson: —.
- **S-25: user can link tasks to projects and projects to goals, and see each project as on track, at risk (forecast misses its deadline) or stalled (14 days without a completed task).** — Archived 2026-12-21 → `context/archive/2026-12-21-projects-goals-health/`. Lesson: —.
- **S-26: user can see a reporting page — completion, planned vs done, postpones, estimate accuracy, by list and project — with one AI-written takeaway per section.** — Archived 2026-12-21 → `context/archive/2026-12-21-progress-reports/`. Lesson: —.
- **S-21: user is prompted after about 3 postponements to break the task down (as an editable AI proposal), hand it off, book a slot or delete it.** — Archived 2026-12-22 → `context/archive/2026-12-22-stuck-task-decisions/`. Lesson: —.
- **S-28: user can get the top 3 researched options, near their home location, for a task that needs outside information, or request research on any task.** — Archived 2026-12-22 → `context/archive/2026-12-22-local-recommendations/`. Lesson: —.
- **S-29: user can pick from proposed product options (price, shop, reviews, link) for a purchase task and complete the order themselves.** — Archived 2026-12-22 with `local-recommendations` (built together) → `context/archive/2026-12-22-local-recommendations/`. Lesson: —.
- **S-23: user can search all tasks.** — Archived 2026-12-22 → `context/archive/2026-12-22-task-search/`. Lesson: —.
- **S-17: user can chat with their tasks — ask questions and request changes to one task or a group — including from inside a task with its research results in context.** — Archived 2026-12-23 → `context/archive/2026-12-23-chat-with-tasks/`. Lesson: —.
- **S-18: user can let their own AI tools read, create, update, complete and plan tasks on their behalf, with every change logged and undoable.** — Archived 2026-12-23 → `context/archive/2026-12-22-ai-tool-access/`. Lesson: —.
- **S-15: user can add notes and attachments to a task.** — Archived 2026-12-23 → `context/archive/2026-12-23-notes-and-attachments/`. Lesson: —.
- **S-27: user receives a weekly summary at a set time and completes a guided review — wins, slipped tasks — ending in approving next week's plan.** — Archived 2026-12-23 → `context/archive/2026-12-21-weekly-review/`. Lesson: —.
- **S-14: user can capture a photo or screenshot with a note and get a task built from its content.** — Archived 2026-12-23 → `context/archive/2026-12-23-photo-capture/`. Lesson: —.
- **S-24: user can track habits with check-ins and streaks.** — Archived 2026-12-23 → `context/archive/2026-12-23-habits/`. Lesson: —.
- **S-16: user can confirm AI-suggested merges when the same item arrives from different sources; nothing merges silently.** — Archived 2026-12-23 → `context/archive/2026-12-23-duplicate-merge-suggestions/`. Lesson: —.
