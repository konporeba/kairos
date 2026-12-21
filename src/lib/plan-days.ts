// Closed days (S-22): each day's plan result, written by the server's hourly close-day job
// after the owner's midnight, with the streak and freezes after it. The device only reads them:
// history and the streak come from here; today's live progress is worked out in streak.ts.
import type { EntityDef, ServerRow } from '@/lib/sync-model';

export type Outcome = 'hit' | 'miss' | 'freeze' | 'rest' | 'off';

export type PlanDay = {
  id: string;
  /** "YYYY-MM-DD" */
  day: string;
  outcome: Outcome;
  approved: boolean;
  planned: number;
  done: number;
  q1Planned: number;
  q1Done: number;
  /** Hit days in the current run, after this day. */
  streak: number;
  /** Freezes banked after this day (0–2). */
  freezes: number;
  /** Hits since a freeze was last earned (0–4). */
  hitsTowardFreeze: number;
  closedAt: string;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, never>;
};

const OUTCOMES: readonly Outcome[] = ['hit', 'miss', 'freeze', 'rest', 'off'];
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export const planDayEntity: EntityDef<PlanDay> = {
  name: 'plan_day',
  table: 'plan_days',
  columns: 'id, day, outcome, approved, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze, closed_at, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    day: row.day as string,
    outcome: OUTCOMES.includes(row.outcome as Outcome) ? (row.outcome as Outcome) : 'miss',
    approved: row.approved === true,
    planned: count(row.planned),
    done: count(row.done),
    q1Planned: count(row.q1_planned),
    q1Done: count(row.q1_done),
    streak: count(row.streak),
    freezes: count(row.freezes),
    hitsTowardFreeze: count(row.hits_toward_freeze),
    closedAt: row.closed_at as string,
    fieldEditedAt: {},
    fieldSource: {},
  }),
  // Only the server writes plan days.
  fieldToKey: {},
  create: () => null,
  normalise: (row) => row,
  // One small row a day: keep them all, so the history and streak are complete.
  keep: () => true,
  fullFetchFilters: () => [],
};

/** Closed days, newest first. */
export function newestFirst<T extends PlanDay>(days: T[]): T[] {
  return [...days].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}
