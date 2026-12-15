# AI Auto-Sort with Confidence (S-04) — Plan Brief

> Full plan: `context/changes/ai-auto-sort/plan.md`

## What & Why

New tasks get sorted by AI so the owner stops placing them by hand (FR-007), and every AI change is
logged and undoable (FR-008). Jev, a fast decision model with confidence scores, sorts; Claude
corrects titles and writes keywords.

## Starting Point

Tasks, lists, tags and importance/urgency marks exist and sync offline with per-field `owner`/`ai`
sources (the AI can never overwrite an owner field). There is no backend function, scheduler, AI
provider, change log or undo yet.

## Desired End State

While typing, chips preview Jev's list, tags and priority. After saving, confident choices apply on
their own, unsure ones wait as one-tap suggestions, the title is spell-fixed (original kept), and
keywords appear. Each AI field shows "AI · Undo"; an AI activity screen lists every AI change and
pending suggestion. A 5-minute job catches anything missed.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Sorting model | Jev (`jev-1.14.0`, TypeSafe AI) | Owner's choice; ~0.1 s decisions with confidence, near-zero cost |
| Free-text work | Claude Haiku 5.5 for title fix + keywords | Jev can't write text |
| When | Live preview while typing + final sort after save | Owner's "on the fly"; save never waits for AI |
| Confidence | Fixed bands: ≥0.90 apply, 0.67–0.90 suggest, below ignore; adapt from undos/confirmations | Owner's choice; vendor's starting pattern |
| Title correction | Automatic, only while the title is untouched since capture; Undo | Owner's choice; narrow exception to the owner-wins rule |
| Labels | Existing lists/tags only | No clutter; Jev picks from options |
| Undo surface | Per task + AI activity screen | FR-008; reused by chat (S-17) and AI tools (S-18) |
| Which tasks | New captures + "Sort with AI" on request | Nothing old changes by surprise |
| Out of S-04 | Web research (S-28), time estimates (S-19/20), description fixes (S-15) | Keep S-04 shippable |

## Scope

**In scope:** AI change log + undo, keywords field, title rule, F5 fix, `ai-sort` function (Jev +
Claude), after-sync trigger + 5-min sweep job, suggestions UI, "Sort with AI", threshold learning,
live preview.

**Out of scope:** new lists/tags by AI, AI date changes, sorting all existing tasks at once, notes,
research, estimates, fine-tuning.

## Architecture / Approach

Device saves first → syncs → calls `ai-sort` (owner JWT); the pg_cron sweep calls it too (secret
header). The function asks Jev (list, tags, importance, urgency) and Claude (title, keywords), applies
bands, and writes through one SQL function that applies the fields as an `ai` change and logs
before/after atomically. The log syncs to devices as a read-mostly entity; undo/accept are owner
changes through normal sync. `ai-preview` is a read-only Jev call behind a debounced hook.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Change log and undo | Log, undo, merge rules (title, F5), activity screen — no AI yet | Getting server/device merge mirror exact |
| 2. Sorting function | Jev + Claude sort after save; sweep job with heartbeat | Jev "early access": availability, US hosting, unspecified retention |
| 3. Review screens and learning | Suggestions, AI badges, Sort with AI, adaptive thresholds | Threshold rules too twitchy or too slow |
| 4. Live preview | Debounced chips in the capture bar | Request volume; chip vs. parser conflicts |

**Prerequisites:** owner's TypeSafe (Jev) and Anthropic API keys, set as Supabase secrets by the owner.
**Estimated effort:** ~4–5 sessions.

## Open Risks & Assumptions

- Jev is labelled early access; its retention period is unstated (US-hosted, no training on inputs). Task titles include work topics.
- Jev's confidence calibration is a vendor claim; the fixed bands may need early adjustment.
- Fixing titles automatically relaxes "AI never overwrites the owner" for titles only (owner-approved).

## Success Criteria (Summary)

- New captures arrive sorted or with a one-tap suggestion, without slowing capture.
- Every AI change is visible and undoable; nothing the owner set by hand is changed (except an untouched title fix).
- The sweep job's heartbeat shows the sorter is alive.
