# Chat with Tasks (S-17) — Plan Brief

> Full plan: `context/changes/chat-with-tasks/plan.md`

## What & Why

You chat with your tasks in the app (FR-010). You ask questions ("what's due this week?") and ask for changes to one task or a group ("move the dentist task to Friday"). The AI works out which tasks you mean and asks when it isn't sure. You can also open the chat from inside a task, with that task and its research results already loaded (FR-038). Every change is logged and can be undone, so letting the chat change things is safe.

## Starting Point

S-18 already built most of the server side:
- one logged, undoable write path for AI-made changes: `public.apply_agent_changes`, 50 tasks a call, one batch per call, shown in AI activity under the caller's name with Undo all
- nine tested read and write tools, already separate from the MCP server

The app has no message-list screen, and nothing calls Claude with the app's own tools or streams progress yet.

## Desired End State

- A **Chat** link on Today and **Ask about this task** on a task open the chat.
- Changes to 1–5 tasks apply at once, with **Undo** on the reply.
- Deletes and larger groups show a list with **Confirm** and **Cancel**, then apply in parts of 50, with one Undo for the whole request.
- When it isn't sure which task you mean, it asks with a button per match.
- While it works, animated dots and a short live line ("Searching your tasks for 'dentist'…") show what it's doing.
- Conversations are kept for 7 days.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| When changes apply | 1–5 tasks at once with Undo; deletes and more than 5 tasks wait for Confirm | Fast for everyday edits; a misread "everything" can't silently touch 40 tasks. |
| Ambiguity | Ask with tappable choices, change nothing until picked | The roadmap rule: "a question, not a guess". |
| Groups over 50 | Show the count, confirm, apply in parts of 50, one Undo | Does what you asked, within the write path's 50-task cap. |
| Owner-set fields | Chat acts as you (may change them), logged under "Kairos chat" | "Move my dentist to Friday" has to work; S-18 set the precedent. |
| History | Kept 7 days, at most 50 messages per conversation, not synced | You can step away and come back; tiny storage on the Free plan. |
| Entry points | "Chat" on the Today header, plus "Ask about this task" | Fits the current layout without a 4th tab. |
| Model | Claude Sonnet 5.5 | Reliable at choosing tools and noticing ambiguity, the core of this slice. |
| Daily cap | 100 messages a day | Bounds cost if something loops; far above normal use. |
| Scope | Change tasks only; read lists, tags, projects and the day plan | Reuses S-18's tested write path as-is. |
| Waiting | Animated dots plus a live status line; the reply appears whole | Shows what the agent is doing (your request) without streaming the reply text. |
| Failure | Show what already changed (with Undo); keep your message to resend | Nothing hidden or lost. |
| Testing | A fake model scripted to call specific tools, plus a live check run by hand | Every safety rule tested deterministically; the real model checked once. |

## Scope

**In scope:**
- `chat_messages` and `chat_usage` tables with RPCs for the cap and pruning
- the `task-chat` edge function: a Sonnet tool loop, the confirm rule enforced on the server, `ask_owner`, streamed status lines, Confirm/Cancel
- the `/chat` screen and its two entry points
- tests, docs and the AGENTS.md rule

**Out of scope:**
- chat changes to lists, tags, projects, plans or settings
- streaming the reply text
- a history screen
- offline chat
- a golden prompt set in CI
- native streaming work

## Architecture / Approach

1. The app saves nothing locally. It sends your message to `task-chat`, which checks the cap, saves the message and runs Claude Sonnet 5.5 with the S-18 tools plus `ask_owner`.
2. Reads use the owner-filtered server path. Writes go through `apply_agent_changes` as "Kairos chat", one batch per call. The server holds back deletes, or more than 5 tasks, as a proposal until you Confirm.
3. The function streams short status lines and ends with the saved reply. The app shows the conversation, choices, proposal cards and Undo, and syncs after changes.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Data and shared server pieces | Chat tables, cap and prune RPCs; S-18 tool deps and schemas shared | Breaking `kairos-mcp` while moving code (its tests must pass unchanged) |
| 2. The chat function | Tool loop, confirm rule, `ask_owner`, status stream, Confirm/Cancel, tests and live check | Real-model behaviour (asking vs guessing) only checked by hand |
| 3. The chat screen | `/chat` with choices, proposals, Undo, working indicator and entry points | Reading a streamed response in the iPhone Home Screen web app |
| 4. Integration and docs | Connected-tools and AI activity checks, AGENTS.md, PRD and infrastructure notes | Low |

**Prerequisites:** S-04 and S-18 are on main. `ANTHROPIC_API_KEY` is already a function secret.
**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Sonnet must reliably call `ask_owner` instead of guessing. This is checked by the live script, not CI. The server still refuses deletes and more than 5 tasks without your Confirm.
- Turns are bounded at 100 s and 8 model calls, so a very complex request may end as "stopped", keeping what it already changed.
- Reading a streamed response is assumed to work in iOS Safari's Home Screen mode. If it doesn't, the app reads the whole response at the end and shows only the final reply.

## Success Criteria (Summary)

- You can ask about and change your tasks in plain words, and every change is undoable from the reply or from AI activity.
- An ambiguous request asks you; a bulk request or a delete waits for your Confirm.
- From inside a task, the chat answers using that task and its research.
