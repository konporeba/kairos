# Task Search — Plan Brief

> Full plan: `context/changes/task-search/plan.md`

## What & Why

Roadmap S-23 (FR-014): the owner can search all tasks. It is a parity feature from the current task app and part of switching to Kairos. Without it, a task can only be found by browsing the right list.

## Starting Point

No search exists. The device holds open tasks and those completed in the last 7 days in memory, so search over them can be instant and offline. Older completed tasks exist only on the server. Tapping one of those today would open "Task not found".

## Desired End State

A search field at the top of the List tab. As the owner types, matching tasks appear in sections: Open, Completed in the last 7 days, and (when online) Older completed from the server. Matching ignores case and Polish accents and treats each typed word as a word prefix: "piecyk gaz" finds "Umówić serwis piecyka gazowego". An older completed task is a read-only row with a Reopen button.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| How far back | Device results instantly, plus a server query for older completed tasks when online | "All tasks" includes history the device doesn't keep, and instant offline results stay |
| Matching | Every word must be a word prefix; case- and accent-insensitive (ł→l) | Polish inflection ("piecyka") and typing without accents both just work |
| Fields | Title, capture text, keywords, checklist, live tag names, live list name | Covers what the AI writes for finding things; waiting-for and meeting quotes are left out |
| Entry point | Field atop the List tab; results replace the nav rows while typing | No new tab; one tap away |
| Order | Sections Open → Completed (7 days) → Older; title hits first, then due soonest, newest capture, id | The likely target is on top, and the order is deterministic |
| Subtasks and deleted tasks | Subtasks shown with their parent's title; deleted tasks never | Nothing hidden in a parent, no clutter from the trash |
| Older results | Read-only row; tap → Reopen | Old work can be found and brought back without fetching history onto the device |

## Scope

**In scope:** pure matching and ranking module, `search_completed_tasks` RPC (RLS, pgTAP), debounced online query, List-tab UI with offline, loading and empty states, Reopen.

**Out of scope:** notes and attachments (S-15 extends search), fuzzy matching, filters and operators, smart lists (FR-034), deleted-task search, a full task screen for old tasks, AI search, server indexes.

## Architecture / Approach

`src/lib/search.ts` normalises text and queries and ranks device tasks synchronously on each keystroke. `useOlderSearch` debounces (400 ms, ≥ 2 characters) a call to `public.search_completed_tasks`, a security-invoker plpgsql function that uses `unaccent` and returns at most 50 small rows completed more than 6 days ago. The 1-day overlap with the device window is deduped by id on the client. `SearchResults` renders the three sections; `OlderResultRow` offers Reopen through the existing `complete(id, false)`.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Matching core | `search.ts` + Polish-case unit tests | Normalisation edge cases (ł, punctuation) |
| 2. Server search | `search_completed_tasks` RPC, pgTAP, `search-api.ts` | Client and SQL rules drifting apart; `unaccent` lookup under an empty search_path |
| 3. List-tab UI | Field, sections, older rows with Reopen | Reopening a row the device doesn't hold must survive sync (tested) |

**Prerequisites:** S-02 (done); local Supabase via Docker for `test:db`.
**Estimated effort:** ~1–2 sessions across 3 phases.

## Open Risks & Assumptions

- Assumes the sync overlay sends an edit for a row the device doesn't hold. Phase 3 tests this and has a fallback through `update`.
- Device clock skew near the 7-day boundary is covered by the 6-day server window plus dedupe.
- History starts on switch day: only active tasks are imported (FR-019), so Older completed starts empty.

## Success Criteria (Summary)

- The owner finds any task, open or long completed, by typing a few words without accents.
- Search works offline for everything the device holds and says clearly when older results can't be fetched.
- A found old task can be reopened in two taps.
