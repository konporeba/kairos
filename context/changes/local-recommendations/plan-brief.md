# Research Agent (S-28 + S-29) — Plan Brief

> Full plan: `context/changes/local-recommendations/plan.md`

## What & Why

Tasks like "service the gas boiler" or "buy a new kettle" need outside information before you can act. Kairos gets a research agent that does that legwork:

- **Suggests:** the AI suggests research on tasks that need it.
- **Researches:** after you tap, it researches the web and writes ranked options onto the task.
- **Never acts:** it never books, orders or pays.

This delivers FR-036 and FR-037 together. It also adds topic research, which the owner asked for.

## Starting Point

Kairos has no research or web access today, and no home location setting. The existing AI functions (`ai-sort`, `task-breakdown`) and the cron sweep pattern with `job_runs` health checks give the template for a background research job.

## Desired End State

- **Home area:** you set a town or district and a radius in Account.
- **Starting research:** any task has a Research button, with three kinds:
  - **Nearby:** top 3 places, each with a reason.
  - **Products:** top 5 distinct models, each with the best shop plus up to 2 others.
  - **Topic:** a short write-up with its sources.
- **AI suggestions:** tasks the AI recognises show "Research this?".
- **Results:**
  - Results appear on the task within about 2 minutes.
  - A re-run keeps the previous set under "Earlier results".
  - Picking an option pins it on the task.
- **Missed runs:** a sweep finishes runs the app didn't, and Kairos warns if it stops.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Slices | One change for S-28 and S-29 | Products are one result kind of the same engine, so there's no rework later |
| Trigger | AI suggests, you tap | Matches FR-036 and keeps cost in your hands |
| Runner | Backend function job, about 6 searches, about 120 s guard, sweep retries once | No new infrastructure; works when the Pi is off |
| Model | Opus 5.5, medium effort, refusal fallbacks on | Best judgement on ranking and sources |
| "Top" for places | Rating weighted by review count, then distance, then availability, each with a one-line reason | A well-reviewed nearby option beats a thinly reviewed far one; the reason lets you disagree |
| Products | One option per model, best shop plus up to 2 others | You compare products, not one kettle three times |
| Too few results | Show fewer, with a note | Never pads the list with weak picks |
| Home location | Town or district plus a 10, 25 or 50 km radius | Good enough for "near me" and shares little; the device's location is never read |
| Re-run | Replace, keep one earlier set | Fresh results, and nothing lost by mistake |
| Pick | Pin "Chosen: …" on the task | Notes (S-15) don't exist yet; nothing else on the task changes |
| Safety limits | 20 runs a day, one active run per task, results fetched per task (not synced) | Caps cost and egress on the Free plan |

## Scope

**In scope:**
- Home area setting
- Research runs data with RLS
- The `task-research` function and sweep
- Three result kinds
- The task-screen panel, with pick, re-run, earlier results and retry
- AI research hints with Dismiss
- PRD and roadmap updates

**Out of scope:**
- Booking, ordering or paying
- The device's location
- Automatic runs
- Follow-up chat (FR-038, S-17)
- Price tracking
- Full history
- Offline research
- Notes (S-15)
- A Pi or Managed Agents runner

## Architecture / Approach

1. You tap Research, and an RPC checks the rules and queues a `research_runs` row.
2. The app calls `task-research`, which claims the run and calls Opus 5.5 with hosted web search (approximate home area as the location).
3. The function validates the structured result by kind and saves it.
4. A cron sweep every 5 minutes claims queued or stale runs and writes `job_runs`.
5. The task screen reads its runs and refetches while one is active.
6. The AI sort classifies a `research_hint` per task, and you can dismiss it.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Home area and research data | Settings, tables with RLS, start, choose and claim RPCs, cap and retention, PRD and roadmap updates | Getting the cap and the one-active-run rule right |
| 2. The research job | `task-research` with Opus 5.5 and web search, three result schemas, time guard, sweep and `JOBS` entry | Finishing within 150 s; structured output with web search may need a second formatting call |
| 3. Research on the task screen | Research panel, Researching… state, result cards, pick, earlier results, retry | Keeping it readable at iPhone width |
| 4. The AI suggests research | `research_hint` from the sort, "Research this?" with Dismiss, row marker | False positives on ordinary tasks |

**Prerequisites:** S-04 (AI sorting) is archived. The Anthropic key is already a function secret.
**Estimated effort:** about 4 sessions, one per phase.

## Open Risks & Assumptions

- **Run time:** Opus 5.5 with about 6 searches is assumed to finish within about 120 s. If runs often time out, lower the search count or effort.
- **Web-search quality:** results depend on what the hosted search finds for Polish local services. The manual checks in Phases 2 and 3 test this with real tasks.
- **Cost:** about 20 runs a day at most. Opus 5.5 is the priciest of the three models, and you chose it.

## Success Criteria (Summary)

- Researching the boiler task gives up to 3 nearby services within your radius, each with a reason. Researching a kettle gives up to 5 distinct models with prices and shops.
- Nothing is researched without your tap, nothing is ever booked or bought, and the device's location is never used.
- A run interrupted by closing the app still finishes, and Kairos warns if the research sweep stops.
