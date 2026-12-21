// Weekly reviews on the device (S-27): one row per Mon–Sun week, synced as entity
// "weekly_review". The weekly-summary job and function write the summary (figures, AI text); the
// owner writes only when they opened and finished the review, each once (the first write wins,
// as in the server's sync.apply_weekly_review_change). The id is the same on every device and on
// the server (sync.weekly_review_id), so a review opened before its summary exists lands on the
// row the job fills later.
import { stableId } from '@/lib/day-plans';
import type { Change, EntityDef, ServerRow } from '@/lib/sync-model';

export type WinFigure = { taskId: string; title: string; quadrant: 1 | 2 | 3 | 4; keptPromise: boolean; completedAt: string };
export type SlippedFigure = { taskId: string; title: string; count: number; days: number };

/** The week's figures as sync.week_review_figures returns them (stored on the row, or live). */
export type WeekFigures = {
  weekStart: string;
  weekEnd: string;
  soFar: boolean;
  completed: number;
  planned: { planned: number; done: number; hit: number; missed: number; rest: number; freeze: number; off: number; unplanned: number };
  postpones: { count: number; days: number; owner: number; auto: number };
  promises: { due: number; kept: number };
  wins: WinFigure[];
  winsTotal: number;
  projectsDone: { id: string; name: string }[];
  slipped: SlippedFigure[];
  slippedTotal: number;
  lateFollowUps: number;
};

export type SummaryStatus = 'pending' | 'ok' | 'failed';

export type WeeklyReview = {
  id: string;
  /** "YYYY-MM-DD", a Monday. */
  weekStart: string;
  openedAt: string | null;
  finishedAt: string | null;
  /** When the server made the week's summary; null until then. */
  summarisedAt: string | null;
  figures: WeekFigures | null;
  summaryText: string | null;
  summaryStatus: SummaryStatus | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, 'owner'>;
};

export type WeeklyReviewFields = Partial<{ week_start: string; opened_at: string; finished_at: string }>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const quadrant = (v: unknown): 1 | 2 | 3 | 4 => (v === 1 || v === 2 || v === 3 ? v : 4);

/** A list of wins (the figures' `wins`, or weekly_review_wins) read leniently. */
export function parseWins(value: unknown): WinFigure[] {
  return arr(value).map((w) => ({
    taskId: str(w.task_id),
    title: str(w.title),
    quadrant: quadrant(w.quadrant),
    keptPromise: w.kept_promise === true,
    completedAt: str(w.completed_at),
  }));
}

/** sync.week_review_figures's answer read leniently; null when it is not one. */
export function parseWeekFigures(value: unknown): WeekFigures | null {
  const f = obj(value);
  if (typeof f.week_start !== 'string' || !DAY.test(f.week_start)) return null;
  const planned = obj(f.planned);
  const postpones = obj(f.postpones);
  const promises = obj(f.promises);
  return {
    weekStart: f.week_start,
    weekEnd: typeof f.week_end === 'string' && DAY.test(f.week_end) ? f.week_end : f.week_start,
    soFar: f.so_far === true,
    completed: num(f.completed),
    planned: {
      planned: num(planned.planned),
      done: num(planned.done),
      hit: num(planned.hit),
      missed: num(planned.missed),
      rest: num(planned.rest),
      freeze: num(planned.freeze),
      off: num(planned.off),
      unplanned: num(planned.unplanned),
    },
    postpones: { count: num(postpones.count), days: num(postpones.days), owner: num(postpones.owner), auto: num(postpones.auto) },
    promises: { due: num(promises.due), kept: num(promises.kept) },
    wins: parseWins(f.wins),
    winsTotal: num(f.wins_total),
    projectsDone: arr(f.projects_done).map((p) => ({ id: str(p.id), name: str(p.name) })),
    slipped: arr(f.slipped).map((s) => ({ taskId: str(s.task_id), title: str(s.title), count: num(s.count), days: num(s.days) })),
    slippedTotal: num(f.slipped_total),
    lateFollowUps: num(f.late_follow_ups),
  };
}

/** The weekly review id of an owner's week: sync.weekly_review_id on the server. */
export function weeklyReviewId(ownerId: string, weekStart: string): string {
  return stableId(`${ownerId}|weekly_review|${weekStart}`);
}

const STATUSES: readonly SummaryStatus[] = ['pending', 'ok', 'failed'];
const instant = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Each owner-written field is set once: the first value stays (sync.apply_weekly_review_change). */
const FIRST_WRITE: Record<string, keyof WeeklyReview> = { week_start: 'weekStart', opened_at: 'openedAt', finished_at: 'finishedAt' };

export const weeklyReviewEntity: EntityDef<WeeklyReview> = {
  name: 'weekly_review',
  table: 'weekly_reviews',
  columns: 'id, week_start, opened_at, finished_at, summarised_at, figures, summary_text, summary_status, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    weekStart: str(row.week_start),
    openedAt: instant(row.opened_at),
    finishedAt: instant(row.finished_at),
    summarisedAt: instant(row.summarised_at),
    figures: parseWeekFigures(row.figures),
    summaryText: typeof row.summary_text === 'string' && row.summary_text !== '' ? row.summary_text : null,
    summaryStatus: STATUSES.includes(row.summary_status as SummaryStatus) ? (row.summary_status as SummaryStatus) : null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, 'owner'> | null) ?? {},
  }),
  fieldToKey: { week_start: 'weekStart', opened_at: 'openedAt', finished_at: 'finishedAt' },
  create: (id, fields) => {
    const week = fields.week_start;
    if (typeof week !== 'string' || !DAY.test(week)) return null;
    return {
      id,
      weekStart: week,
      openedAt: instant(fields.opened_at),
      finishedAt: instant(fields.finished_at),
      summarisedAt: null,
      figures: null,
      summaryText: null,
      summaryStatus: null,
    };
  },
  // First write wins, never the AI: a later or replayed value never moves a set one.
  mayApply: (row: WeeklyReview, field: string, change: Change) => {
    const key = FIRST_WRITE[field];
    return change.source === 'owner' && key !== undefined && (row[key] === null || row[key] === '');
  },
  normalise: (row) => row,
  // About 52 small rows a year: keep them all, so past weeks show offline.
  keep: () => true,
  fullFetchFilters: () => [],
};
