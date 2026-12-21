// Reports (S-26, FR-032): the periods shown, the server's summary as the device reads it, and
// the sections the device works out itself from rows it already keeps: planned vs done (closed
// days, plan-days.ts) and estimate accuracy (completion snapshots and logged time). Pure, so it
// is unit-tested; the call to the server is report-api.ts.
//
// "Done" matches the server's report_summary: a top-level task (no parent, or a deleted one)
// with completedAt set, on the local day of completedAt. Each repeat copy is its own task; a
// task deleted after it was done still counts.
import type { PlanDay } from '@/lib/plan-days';
import { addDays } from '@/lib/postponements';
import { type EstimateSource, liveParent, localDay, type Task } from '@/lib/tasks';
import { actualMinutes, type TimeEntry } from '@/lib/time-entries';

export type ReportRange = 'week' | 'month';

/** Weeks shown (Monday to Sunday) and months shown, each ending with the current one. */
export const PERIOD_COUNT: Record<ReportRange, number> = { week: 8, month: 6 };

export type ReportPeriod = {
  /** "YYYY-MM-DD", a Monday or the 1st. */
  start: string;
  /** "YYYY-MM-DD", the Sunday or the month's last day. */
  end: string;
  /** Holds today: its numbers are "so far". */
  current: boolean;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** The periods shown, oldest first, ending with the one holding `today` (device-local "YYYY-MM-DD"). */
export function reportPeriods(range: ReportRange, today: string): ReportPeriod[] {
  const count = PERIOD_COUNT[range];
  const out: ReportPeriod[] = [];
  if (range === 'week') {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    const monday = addDays(today, -((weekday + 6) % 7));
    for (let i = count - 1; i >= 0; i--) {
      const start = addDays(monday, -7 * i);
      out.push({ start, end: addDays(start, 6), current: i === 0 });
    }
    return out;
  }
  const [y, m] = today.split('-').map(Number);
  for (let i = count - 1; i >= 0; i--) {
    const first = new Date(Date.UTC(y, m - 1 - i, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    out.push({
      start: `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-01`,
      end: `${last.getUTCFullYear()}-${pad(last.getUTCMonth() + 1)}-${pad(last.getUTCDate())}`,
      current: i === 0,
    });
  }
  return out;
}

/** The index of the period holding a day, or -1. */
export function periodOf(periods: readonly ReportPeriod[], day: string): number {
  return periods.findIndex((p) => p.start <= day && day <= p.end);
}

/** The period chosen by default: the last full one (the one before the current). */
export function defaultPeriod(periods: readonly ReportPeriod[]): number {
  return Math.max(0, periods.length - 2);
}

// --- The server's summary --------------------------------------------------------------------

export type BreakdownRow = { id: string | null; name: string; completed: number; postponed: number };
export type TopPostponed = { taskId: string; title: string; count: number; days: number };

export type SummaryPeriod = ReportPeriod & {
  completed: number;
  postpones: { count: number; days: number; owner: number; auto: number; top: TopPostponed[] };
  /** Shared dates whose day has come (or whose task is done), and those kept. */
  promises: { due: number; kept: number };
  lists: BreakdownRow[];
  projects: BreakdownRow[];
};

export type ReportSummary = { range: ReportRange; today: string; periods: SummaryPeriod[] };

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function breakdownRow(value: unknown): BreakdownRow {
  const r = obj(value);
  return {
    id: typeof r.id === 'string' ? r.id : null,
    name: str(r.name) || 'Untitled',
    completed: num(r.completed),
    postponed: num(r.postponed),
  };
}

/** report_summary's answer read leniently; null when it is not one. */
export function parseReportSummary(value: unknown): ReportSummary | null {
  const v = obj(value);
  if ((v.range !== 'week' && v.range !== 'month') || typeof v.today !== 'string' || !Array.isArray(v.periods)) return null;
  const periods = v.periods.map((raw): SummaryPeriod => {
    const p = obj(raw);
    const post = obj(p.postpones);
    const prom = obj(p.promises);
    return {
      start: str(p.start),
      end: str(p.end),
      current: p.current === true,
      completed: num(p.completed),
      postpones: {
        count: num(post.count),
        days: num(post.days),
        owner: num(post.owner),
        auto: num(post.auto),
        top: arr(post.top).map((t) => {
          const r = obj(t);
          return { taskId: str(r.taskId), title: str(r.title), count: num(r.count), days: num(r.days) };
        }),
      },
      promises: { due: num(prom.due), kept: num(prom.kept) },
      lists: arr(p.lists).map(breakdownRow),
      projects: arr(p.projects).map(breakdownRow),
    };
  });
  return { range: v.range, today: v.today, periods };
}

/**
 * The first `n` rows by completed, then postponed (ties keep the given order: the server's,
 * by name), and the rest summed as "Other".
 */
export function topRows<T extends { completed: number; postponed: number }>(
  rows: readonly T[],
  n = 5,
): { shown: T[]; other: { count: number; completed: number; postponed: number } } {
  const sorted = rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => b.row.completed - a.row.completed || b.row.postponed - a.row.postponed || a.i - b.i)
    .map(({ row }) => row);
  const rest = sorted.slice(n);
  return {
    shown: sorted.slice(0, n),
    other: {
      count: rest.length,
      completed: rest.reduce((sum, r) => sum + r.completed, 0),
      postponed: rest.reduce((sum, r) => sum + r.postponed, 0),
    },
  };
}

// --- Planned vs done -------------------------------------------------------------------------

export type PlannedDone = {
  /** Planned and done on approved days that were hit or missed. */
  planned: number;
  done: number;
  /** done / planned over those days; null without any. */
  share: number | null;
  hit: number;
  missed: number;
  rest: number;
  freeze: number;
  off: number;
  /** Closed days without an approved plan, and days with no closed row since the first one. */
  unplanned: number;
};

/**
 * Per period, from the closed days (S-22). Today is left out until it is closed, and so are days
 * before the first closed day (the app was not in use yet). Rest, freeze and off days are counted
 * but kept out of the share, as in the streak.
 */
export function plannedVsDone(periods: readonly ReportPeriod[], planDays: readonly PlanDay[], today: string): PlannedDone[] {
  const byDay = new Map(planDays.map((d) => [d.day, d]));
  const first = planDays.reduce<string | null>((min, d) => (min === null || d.day < min ? d.day : min), null);
  return periods.map((p) => {
    const r: PlannedDone = { planned: 0, done: 0, share: null, hit: 0, missed: 0, rest: 0, freeze: 0, off: 0, unplanned: 0 };
    if (first === null) return r;
    let shared = 0;
    for (let day = p.start < first ? first : p.start; day <= p.end && day < today; day = addDays(day, 1)) {
      const d = byDay.get(day);
      if (!d) {
        r.unplanned += 1;
        continue;
      }
      if (d.outcome === 'rest' || d.outcome === 'freeze' || d.outcome === 'off') {
        r[d.outcome] += 1;
      } else if (!d.approved) {
        r.unplanned += 1;
      } else {
        r[d.outcome === 'hit' ? 'hit' : 'missed'] += 1;
        r.planned += d.planned;
        r.done += d.done;
        shared += 1;
      }
    }
    r.share = shared > 0 && r.planned > 0 ? r.done / r.planned : null;
    return r;
  });
}

// --- Estimate accuracy -----------------------------------------------------------------------

/** Timed tasks the range needs before its accuracy is shown as a figure. */
export const MIN_ACCURACY_SAMPLES = 5;
/** Within this share of the estimate counts as accurate. */
export const WITHIN_SHARE = 0.25;

export type Accuracy = {
  samples: number;
  within: number;
  /** Median of actual / estimate; null without samples. */
  ratio: number | null;
};

export type AccuracyReport = {
  periods: Accuracy[];
  total: Accuracy & { bySource: Record<EstimateSource, { samples: number; within: number }>; enough: boolean };
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Whether a task counts as done in reports (see the header). */
export function isReportDone(task: Task, byId: Map<string, Task>): boolean {
  return task.completedAt !== null && liveParent(task, byId) === null;
}

/**
 * How close the estimate in force at completion (S-26 phase 1) came to the time taken, per period
 * and over the range. Only done tasks with a snapshot and logged time count.
 */
export function estimateAccuracy(periods: readonly ReportPeriod[], tasks: readonly Task[], entries: readonly TimeEntry[]): AccuracyReport {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const entriesByTask = new Map<string, TimeEntry[]>();
  for (const e of entries) {
    const list = entriesByTask.get(e.taskId);
    if (list) list.push(e);
    else entriesByTask.set(e.taskId, [e]);
  }
  const ratios = periods.map(() => [] as number[]);
  const within = periods.map(() => 0);
  const bySource: AccuracyReport['total']['bySource'] = {
    owner: { samples: 0, within: 0 },
    learned: { samples: 0, within: 0 },
    default: { samples: 0, within: 0 },
  };
  for (const task of tasks) {
    const estimate = task.completedEstimateMinutes;
    const source = task.completedEstimateSource;
    if (!estimate || !source || !isReportDone(task, byId)) continue;
    const at = periodOf(periods, localDay(new Date(task.completedAt as string)));
    if (at < 0) continue;
    const own = entriesByTask.get(task.id);
    const actual = own ? actualMinutes(task.id, own) : null;
    if (!actual || actual <= 0) continue;
    const ok = Math.abs(actual - estimate) <= estimate * WITHIN_SHARE;
    ratios[at].push(actual / estimate);
    if (ok) within[at] += 1;
    bySource[source].samples += 1;
    if (ok) bySource[source].within += 1;
  }
  const all = ratios.flat();
  return {
    periods: ratios.map((r, i) => ({ samples: r.length, within: within[i], ratio: median(r) })),
    total: {
      samples: all.length,
      within: within.reduce((a, b) => a + b, 0),
      ratio: median(all),
      bySource,
      enough: all.length >= MIN_ACCURACY_SAMPLES,
    },
  };
}
