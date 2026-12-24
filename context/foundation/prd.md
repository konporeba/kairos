---
project: "Task Manager"
version: 1
status: draft
created: 2026-12-13
context_type: greenfield
product_type: mobile          # iPhone app primary, with a web version (see Open Questions #2)
target_scale:
  users: small                # single user (the owner)
  qps: low
  data_volume: small
timeline_budget:
  mvp_weeks: 14               # owner accepted the sustained-effort cost on 2026-12-13
  hard_deadline: null
  after_hours_only: true      # afternoons and weekends
---

# Task Manager — Product Requirements

## Vision & Problem Statement

**Pain (user's words):** "Too much manual planning and placement of the tasks, it is not integrated with my harness [the user's wider AI tool setup], it lacks some functionalities like postpone due day count." In [the current task app] "sometimes it is difficult to record all tasks especially in a busy day when I don't have a lot of time for tasks capture." Follow-up is weak for "tasks assigned to other people where I wait for update" and for "tasks which appears during the meetings — it should be determined from meeting notes." [The current task app] "has many great features but I would like to manage most of the tasks automatically with AI on top of it" — "systems of AI agents which support me with daily capture of tasks."

- Pain: capture and planning are manual; tasks go unrecorded on busy days; delegated and meeting-born tasks slip; missing capabilities (postpone count, workload-based completion forecast).
- Moments: busy days with no time to capture; right after meetings; while waiting on others; planning/placing tasks on the calendar; when a client/colleague asks when something will be ready.
- Cost today: unrecorded tasks, time spent on manual planning, delegated/meeting follow-ups slipping. (No concrete recent incident given — could strengthen later.)
- Pain category: workflow friction, data trapped elsewhere (email, meeting notes, photos, voice), coordination overhead (waiting-for/delegated), missing capability.

**Insight:** (1) AI is now cheap and good enough to classify, plan and extract tasks reliably — the current task app predates that. (2) A personal tool can integrate deeply with the owner's exact tool setup (email inbox, meeting-notes tool, AI tools) in a way a mass-market product cannot. (3) The tool should do the planning; the user approves.

## User & Persona

**Primary persona:** the owner (single named user). Long-time power user of the current task app managing own work, client and colleague commitments, and tasks delegated to others; uses a wider AI tool setup (AI assistants, a meeting-notes tool, email) and works on web and iOS. Reaches for the product: on busy days to dump tasks fast, after meetings, when following up with people, when planning the week, and when asked "when will it be ready?". Clients/colleagues are not users — only recipients of information the owner shares.

## Success Criteria

### Primary
- Current task app cancelled: 2 consecutive weeks running every day from the app without opening the current task app.
- Nothing lost from meetings/email: over 2 weeks, every action item from meetings and flagged emails becomes a task without the owner typing it.
- Planning time cut: daily planning takes < 5 minutes, mostly approving the AI's plan.
- Fewer slipped follow-ups: no delegated / waiting-for task passes its follow-up date unnoticed.

### Secondary
- Postpones trend down: weekly postpone count falls month over month.
- Forecasts trusted: ready-by dates given to clients hold most of the time.
- AI sorting rarely corrected: owner seldom fixes list/tags/keywords the AI assigned.
- Weekly review is a habit: owner completes the in-app weekly review most weeks.

### Guardrails
- No task is ever silently lost: every capture lands somewhere visible, even if the AI fails.
- The AI never deletes or moves things the owner set manually (date, list, priority).
- Capture stays instant: adding a task never waits on the AI.
- Private data stays the owner's: email, meeting and photo content is used only for the owner's tasks, never shared, and never used to train AI models. (Revised in Phase 5: owner chose to keep originals attached to tasks, replacing "not kept longer than needed".)

## User Stories

### US-01: The AI runs the owner's day

- **Given** the owner has tasks captured from quick add, email, meeting notes and photos, already sorted into lists with tags, keywords and an Eisenhower priority
- **When** they open the app in the morning
- **Then** they see today's plan: tasks in order with time slots around their meetings (read from a work-calendar screenshot), which they approve or adjust in under 5 minutes, then work through (complete / postpone), with the plan updating as new tasks arrive

#### Acceptance Criteria
- Every task captured since yesterday, from any source, is either in the plan, in a later slot, or held for one-tap confirmation — none missing.
- Overdue tasks are already re-placed, each with a one-line reason, and their postpone count increased.
- If the day holds more work than free hours, the owner is told and offered what to defer.
- Times, lists or priorities the owner set by hand are not changed by the plan.

## Functional Requirements

### Capture
- FR-001: Owner can capture a task in one line, typed or dictated, on web and iPhone, writing dates, priority and list in plain language; the AI fills in the rest. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-002: Owner can capture from any iPhone app via the share menu, by voice assistant, or from a home-screen widget. Priority: nice-to-have
  > Socrates: Counter-argument accepted: "quick add is enough" — one-tap app open + quick add is already fast. Resolution: demoted from must-have to nice-to-have.
- FR-003: Owner can turn emails they star, label or forward into tasks that link back to the source email. Priority: must-have
  > Socrates: Counter-argument accepted: "AI scanning the whole inbox = noise". Resolution: narrowed — only emails the owner explicitly starred/labelled/forwarded become tasks.
  > Revised 2026-12-23 (S-13 dropped): the owner turns an email into a task by capturing a screenshot of it (FR-005, S-14), on any device and for work Outlook too; no forwarding address and no mailbox access. The screenshot stays on the task as its source; there is no link back to the mailbox.
- FR-004: Owner can have action items from the owner's meeting-notes tool become tasks automatically — including items owed by other people, which become waiting-for tasks. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written (automatic, not review-gated by default).
- FR-005: Owner can capture a photo or screenshot with a note and get a task built from its content. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-006: Owner can have the AI suggest merging the same item arriving from different sources; merges happen only after the owner confirms. Priority: must-have
  > Socrates: Counter-argument accepted: "wrong merges lose information". Resolution: AI suggests merges, owner confirms; never merges silently.

### AI organisation
- FR-007: Owner can have every new task automatically assigned a list, tags, keywords and an Eisenhower priority; when the AI is not confident, the task waits for a one-tap confirmation; the AI learns from the owner's corrections. Priority: must-have
  > Socrates: Counter-argument accepted: "urgency/importance is personal". Resolution: AI learns from corrections; assigned priority is always visible and easy to change.
- FR-008: Owner's AI tools can read, create, update, complete and plan tasks on the owner's behalf; every AI change is logged and can be undone. Priority: must-have
  > Socrates: Counter-argument accepted: "a misbehaving agent can wreck data". Resolution: every AI change logged and undoable.
  > Planned 2026-12-22 (S-18): the owner chose a remote MCP server with OAuth sign-in. A tool acts as the owner, so it may change a date, list or priority the owner set; each change is logged with the tool's name and can be undone one field or one whole call at a time. Tools may also delete tasks (undoable), schedule them and read the day plan, but only change tasks, at most 50 per call. The owner sees and disconnects tools on Account.
- FR-009: Owner can ask the AI to break a task into concrete subtasks, shown as a proposal the owner edits before saving. Priority: must-have
  > Socrates: Counter-argument accepted: "generic steps add clutter". Resolution: on request only, presented as an editable proposal.
- FR-010: Owner can chat with their tasks in the app — ask questions and request changes or updates; the AI works out whether the owner means a specific task or a group of tasks and applies the requested modifications (logged and undoable per FR-008); when it is not confident which tasks are meant, it asks. Priority: must-have
  > Socrates: Originally demoted to nice-to-have ("your AI tools already do this"). Reversed 2026-12-13 by the owner: "I would like to chat with the tasks, AI should understand if I refer to specific task or group of tasks and do requested modifications or updates." Promoted to must-have and expanded from questions-only to questions + modifications.
  > Planned 2026-12-23 (S-17): the chat acts as the owner through S-18's logged write path, under "Kairos chat", so it may change a date, list or priority the owner set; every change can be undone from the reply or AI activity. Changes to 1–5 tasks apply at once; deletes and changes to more than 5 tasks wait for the owner's Confirm (then apply in parts of 50, one Undo). When more than one task could be meant, it asks with a button per task and changes nothing until one is tapped. It changes tasks only (it reads lists, tags, projects and the day plan). Conversations are kept 7 days, at most 50 messages each, and at most 100 messages a day; online only. Model: Claude Sonnet 5.5.

### Task management (parity with the current task app)
- FR-011: Owner can organise tasks in folders, lists and tags, with subtasks, checklists, and start/due dates that are all-day or timed with a duration; priority is a single model — the Eisenhower quadrant derived from importance + urgency. Priority: must-have
  > Socrates: Counter-argument accepted: "priority vs. Eisenhower = two systems". Resolution: one priority model; quadrant derived from importance + urgency.
- FR-012: Owner can set recurring tasks and reminders that notify on iPhone and web. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-013: Owner can add notes and attachments to a task. Priority: must-have
  > Socrates: Counter-argument accepted: "comments are pointless for one user". Resolution: comments dropped; notes + attachments kept.
- FR-014: Owner can search all tasks. Priority: must-have
  > Socrates: Counter-argument accepted: "AI planning makes smart lists less needed". Resolution: search stays must-have; saved filters / smart lists split out to FR-034 as nice-to-have.
- FR-015: Owner can track habits with check-ins and streaks. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-016: Owner can start and stop a timer on a task that logs the real time spent. Priority: must-have
  > Socrates: Counter-argument accepted: "a timer app exists already" — the unique value is logging real durations for estimates (FR-026). Resolution: simple start/stop timer, no Pomodoro features.
- FR-017: Owner can link tasks to projects and projects to goals, and see each project's health (on track / at risk / stalled) by explicit rules. Priority: must-have
  > Socrates: Counter-argument accepted: "'health' needs a definition". Resolution: health rules to be defined in Business Logic (Phase 5).
- FR-018: Owner can create tasks and projects from reusable templates. Priority: nice-to-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as nice-to-have (after switch day).
- FR-019: Owner can import lists, tags and all active (open) tasks from the current task app. Priority: must-have
  > Socrates: Owner's resolution: "I think it is worth to import only active tasks." Completed history is not imported. Consequence: reports (FR-032) and learned estimates (FR-026) start from zero history on switch day.

### Views
- FR-020: Owner can view tasks as Today, List, Calendar, Kanban and Eisenhower matrix on web and iPhone; the Calendar view shows tasks as time blocks inside the app. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: all five views on both platforms. Clarified in FR-022 round: Calendar = in-app view of task blocks, not an external calendar.

### Planning
- FR-021: Owner can get an AI plan for the day each morning — order and time slots around known meetings (FR-035) — approve or adjust it, and have it re-flow automatically when things slip. Priority: must-have
  > Socrates: Counter-argument accepted: "rigid time slots break on first interruption". Resolution: plan re-flows automatically during the day. Meeting times come from work-calendar screenshots (FR-035), not a calendar connection.
- FR-022: Owner can get an AI plan for next week, with tasks placed as blocks in the app's own calendar view by Eisenhower priority, and approve it. The app does not read or write any external calendar. Priority: must-have
  > Socrates: Owner's resolution: "I don't want to have interaction with my calendar, at work I use [a work calendar] to which I won't get approval to connect. By calendar feature I meant to display tasks as blocks in calendar view in app." No external calendar integration.
- FR-023: Owner can be warned when a day or week holds more work than available hours, with suggestions of what to defer. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-024: Owner can have overdue tasks re-placed automatically, each with a one-line reason; every such move counts as a postponement and is surfaced in the end-of-day wrap-up and weekly review. Priority: must-have
  > Socrates: Counter-argument accepted: "auto-rescheduling hides procrastination". Resolution: moves count as postponements and are surfaced in wrap-up and weekly review.
- FR-025: Owner can get an effort estimate and a ready-by date range with a confidence level for a task, based on current workload, copy it as shareable text, and be warned when a shared date is at risk. Priority: must-have
  > Socrates: Counter-argument accepted: "a promised date that slips hurts trust". Resolution: range + confidence instead of a single date; warning when a shared date is at risk.
- FR-026: Owner can see time estimates improve from how long similar tasks actually took, learned from timer data and a one-tap "how long did this take?" at completion. Priority: must-have
  > Socrates: Counter-argument accepted: "you won't track time consistently". Resolution: also learn from a one-tap duration answer at completion.

### Follow-up & motivation
- FR-027: Owner can track waiting-for tasks with the person responsible and a follow-up date, get nudged when follow-up is due, and choose the next follow-up interval from quick options (e.g. 2 / 3 / 7 days). Priority: must-have
  > Socrates: Owner's resolution: "I want to be nudged and I should have option to select if I want to follow up in 2/3/7 days etc."
- FR-028: Owner can see, for each task, how many times its due date was postponed and the total days slipped, with chronic postponers visibly marked. Priority: must-have
  > Socrates: Counter-argument accepted: "a bare count isn't motivating". Resolution: add total days slipped and a visible marker on chronic tasks.
- FR-029: Owner is prompted to decide on a stuck task (break down, delegate, book a time slot, delete) after about 3 postponements. Priority: must-have
  > Socrates: No counter-argument considered decisive. Resolution: kept as written.
- FR-030: Owner can do an end-of-day wrap-up: what got done, what moves to tomorrow, approved in one tap; if skipped, unfinished tasks still move automatically into tomorrow's plan. Priority: must-have
  > Socrates: Counter-argument accepted: "evening ritual gets skipped". Resolution: skipping is safe — tasks move automatically and appear in tomorrow's plan.
- FR-031: Owner can see a streak of days hitting the daily plan that tolerates rest / freeze days, so one bad day does not reset it. Priority: must-have
  > Socrates: Counter-argument accepted: "streaks punish one bad day". Resolution: rest / freeze days allowed.

### Review & reports
- FR-032: Owner can see a reporting page with completion, planned vs done, postpones, estimate accuracy, and breakdowns by list and project over time, each section ending with one AI-written takeaway. Priority: must-have
  > Socrates: Counter-argument accepted: "too many charts, no insight". Resolution: each section ends with one AI-written takeaway. Note: starts empty because only active tasks are imported (FR-019).
- FR-033: Owner receives a weekly summary at a set time with a notification, and can do a guided weekly review in the app — wins, slipped tasks — ending in approving next week's plan. Priority: must-have
  > Socrates: Counter-argument accepted: "the summary should come to you". Resolution: summary is ready at a set time and the owner is notified.
- FR-034: Owner can save filters as smart lists. Priority: nice-to-have
  > Socrates: Split from FR-014 after the owner accepted "AI planning makes smart lists less needed"; deferred.
- FR-035: Owner can capture a screenshot or photo of their work calendar and have the meeting blocks read as busy time for planning. Priority: must-have
  > Socrates: Added when the owner ruled out any calendar connection (the work calendar cannot be connected). Owner chose work-calendar screenshots as the meeting source. Counter-arguments (stale screenshots, misread times) considered; resolution: kept as written.

### Task assistance (added 2026-12-13)
- FR-036: Owner can have the AI research the web for tasks that need outside information (e.g. booking a service, buying something, how-to) using the owner's context and home location, and recommend the top 3 places or services near home as a suggestion on the task, or, for a how-to or other question, a short write-up with its sources; the owner can also request research on any task. Priority: must-have
  > Socrates: Counter-argument accepted: "researching every task = noise + cost". Resolution: only tasks the AI recognises as needing research, offered as a suggestion; manual trigger available. Owner's example: "umówienie serwisu piecyka gazowego" → top 3 picks near the owner.
  > Revised 2026-12-22 (S-28 planning): the owner added topic research — a short write-up with linked sources — beside the top 3 places and services. Research runs only on the owner's tap; the AI only suggests it.
- FR-037: Owner can get the top 5 product options for a purchase task — one per model, each with its best-priced shop and up to 2 other shops (price, shop, reviews, link) — pick one, and complete the order themselves. Priority: must-have
  > Socrates: Counter-argument accepted: "ordering itself is risky" (payments, wrong items, account access). Resolution: the app proposes options; it never places orders or pays.
  > Revised 2026-12-22 (S-28 planning): the owner chose top 5 distinct models, each with the best shop and others, over top 3. A picked option is pinned on the task.
- FR-038: Owner can open the chat (FR-010) from inside a task, with that task and its research results already in context, to follow up on specific points. Priority: must-have
  > Socrates: Owner reframed the per-task chat as chat across tasks that resolves which task(s) are meant (see FR-010); FR-038 kept as the task-scoped entry point.
  > Planned 2026-12-23 (S-17): "Ask about this task" on an open task opens that task's own conversation, with the task, its subtasks and its latest two research results already in context.

## Non-Functional Requirements

- A captured task is visibly saved within 1 second of the owner submitting it, regardless of AI availability.
- List, tags, keywords and priority are applied to a new task within 10 seconds of capture.
- Action items from a meeting appear as tasks within 15 minutes of the meeting notes becoming available.
- The day plan is already built when the owner opens the app in the morning — no waiting.
- With no connection, the owner can capture tasks and view today's plan on iPhone; everything captured offline appears on all devices, sorted, once back online, with nothing lost.
- Email, meeting and photo content sent for AI processing is never used to train AI models; originals stay attached to their tasks and are never shared.
- The owner can export all tasks and history at any time in a portable format.
- Local recommendations use only the home location the owner set in settings; the device's location is never read.
- The iPhone app requires biometric unlock on each open.

## Business Logic

**The app decides what the owner should do and when, based on priority.** (owner's words)

Inputs: every task the owner has (from any capture source), each task's importance and urgency, due dates and hard deadlines, estimated effort, the owner's busy time (meetings read from work-calendar screenshots, fixed-time items), and what others are waiting on. Priority is a single Eisenhower quadrant derived from two judgements: a task is **urgent** when its deadline is soon (within ~2 working days, or a hard deadline from a client or colleague) or when someone is waiting on the owner; a task is **important** when it is a client or work commitment, tied to an active project or goal, or when the owner marked it important — the owner's own marking always wins. When the app is confident about a new task's list, tags, keywords and quadrant it applies them directly; when it is not, the task waits for one-tap confirmation, and the confidence bar adapts to the owner's corrections.

Output: an ordered plan with time slots — for today (re-flowing as the day changes) and for next week (tasks as blocks in the app's calendar). Placement order: fixed-time items and hard deadlines first, then urgent + important (Q1), then important-not-urgent (Q2) in the owner's best hours, then urgent-not-important (Q3); not-urgent-not-important (Q4) is suggested for deletion. When work exceeds available hours, the app says so and proposes what to defer. Overdue tasks are re-placed automatically, each move counting as a postponement. A ready-by forecast for a task comes from where its estimated effort lands in this plan behind higher-priority work, expressed as a date range with a confidence level.

For tasks that need outside information — booking a service, buying something, finding out how — the app researches the web using the owner's context and home location and recommends the top 3 places or services on the task, or a short write-up with sources for a how-to; for purchases it proposes the top 5 products the owner chooses from and orders personally. It never acts outside the app on the owner's behalf.

How the owner meets it: the morning plan is ready on open; the owner approves or adjusts it; the end-of-day wrap-up and weekly review show what moved and why. Supporting definitions: a project is **stalled** when no task in it was completed for 14 days, and **at risk** when its remaining estimated work does not fit before its deadline given current workload. A day **hits the plan** (for streaks) when all of its Q1 tasks and at least 80% of planned tasks are done.

## Access Control

- Single user (the owner); flat model, no roles. No sign-up for anyone else.
- Owner signs in once per device (web and iOS) and stays signed in on that device; data is the same across devices.
- iOS: biometric unlock required each time the app is opened.
- Owner's AI tools / agents (the owner's wider AI tool setup) act on the owner's behalf with full read + write on tasks — create, update, complete, plan — equivalent to the owner.
- Clients / colleagues have no access. Completion forecasts are shared by the owner as copy-ready text (date + confidence) sent through the owner's own channels.
- Unauthenticated requests see nothing.

## Non-Goals

Functional:
- No connection to any external calendar (work or personal) — read or write. The work calendar cannot be connected; meetings enter via screenshots (FR-035) and the Calendar is an in-app view.
- No import of completed history from the current task app — only lists, tags and active tasks (FR-019).
- No acting outside the app on the owner's behalf — it never emails or messages anyone, places orders or pays; follow-ups, estimates and purchase options are prepared for the owner to act on.
- No team or sharing features — single user permanently; no shared lists, in-app assignment or collaboration.
- No training of a custom AI model or self-hosted model — existing hosted models only.
- No Android or desktop apps — iPhone + web only.

Non-functional:
- No full offline mode — offline is limited to capture and viewing today's plan.
- No public App Store release — installed privately for the owner only.
- No enterprise compliance or certifications beyond sensible personal-data hygiene.
- No pixel-perfect clone of the current task app — replicate the features the owner uses, not its look or every setting.

## Open Questions

1. **Which AI model is "JEV"?** Owner describes it as "an AI model which is very fast and decides basing on confidence level." Identity unconfirmed. Owner: user. By: tech-stack selection.
2. ~~**Product type nuance:** iPhone app is primary, with a web version — recorded as `mobile`; both surfaces need all five views (FR-020). Owner: user / tech-stack step.~~ Resolved 2026-12-24: Kairos ships as one Home Screen web app for iPhone and web (tech-stack.md; native build parked), and S-08 built all five views (FR-020) in it, so both surfaces have them.
3. ~~**Meeting-notes access path:** how the app reads meeting notes and action items from the meeting-notes tool reliably (FR-004). Owner: tech-stack / research.~~ Resolved 2026-12-20 (S-12): Wispr Flow's read-only MCP server, polled every 10 minutes by a Supabase Edge Function with tokens from a one-time in-app OAuth sign-in; pasted notes are the fallback.
4. ~~**Email capture mechanism:** star vs. label vs. forward (FR-003) — which one(s), and what level of mailbox access that requires for a single private user. Owner: user + tech-stack.~~ Resolved 2026-12-23: screenshots (FR-005, S-14). Forwarding was planned and built but dropped before release: it needed the owner's portfolio domain on Cloudflare, a paid domain or a Gmail script, none of which the owner wanted.
5. ~~**What makes a recommendation "top" (FR-036/037)?** Ranking criteria — rating, distance, price, availability — and whether they differ for services vs. products. Owner: user. By: planning of that slice.~~ Resolved 2026-12-22 (S-28 planning): balanced ranking — rating weighted by review count, then distance, then availability — with a one-line reason for each pick; products are distinct models, each with its best-priced shop. Fewer options are shown, with a note why, rather than padding the list.
