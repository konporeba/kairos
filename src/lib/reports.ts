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
import { type EstimateSource, localDay, type Task } from '@/lib/tasks';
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
 * by name), and the rest, summed as "Other".
 */
export function topRows<T extends { completed: number; postponed: number }>(
  rows: readonly T[],
  n = 5,
): { shown: T[]; rest: T[]; other: { count: number; completed: number; postponed: number } } {
  const sorted = rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => b.row.completed - a.row.completed || b.row.postponed - a.row.postponed || a.i - b.i)
    .map(({ row }) => row);
  const rest = sorted.slice(n);
  return {
    shown: sorted.slice(0, n),
    rest,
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

/**
 * Whether a task counts as done in reports (see the header). Top-level: no parent, itself, or a
 * parent known to be deleted. A parent the device no longer holds (completed tasks leave after 7
 * days) counts as live, as on the server: deleting a task deletes its subtasks too.
 */
export function isReportDone(task: Task, byId: Map<string, Task>): boolean {
  if (task.completedAt === null) return false;
  if (task.parentId === null || task.parentId === task.id) return true;
  const parent = byId.get(task.parentId);
  return parent !== undefined && parent.deletedAt !== null;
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

// --- Words on the page -----------------------------------------------------------------------

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayMonth(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${MONTH_SHORT[m - 1]}`;
}

/** Under a bar: "5 Jan" for a week, "Jan" for a month. */
export function columnLabel(range: ReportRange, period: Pick<ReportPeriod, 'start'>): string {
  return range === 'week' ? dayMonth(period.start) : MONTH_SHORT[Number(period.start.slice(5, 7)) - 1];
}

/** "Week of 5 Jan", "Jan 2027". */
export function periodLabel(range: ReportRange, period: Pick<ReportPeriod, 'start'>): string {
  return range === 'week' ? `Week of ${dayMonth(period.start)}` : `${MONTH_SHORT[Number(period.start.slice(5, 7)) - 1]} ${period.start.slice(0, 4)}`;
}

/** "this week", "this month" (as a period is called in a sentence). */
export function periodNoun(range: ReportRange): string {
  return range === 'week' ? 'week' : 'month';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 done · 3 more than the week before" ("so far" for the current period). */
export function completionLine(range: ReportRange, completed: readonly number[], at: number, current: boolean): string {
  const now = `${completed[at]} done${current ? ' so far' : ''}`;
  if (at === 0) return now;
  const diff = completed[at] - completed[at - 1];
  const before = `the ${periodNoun(range)} before`;
  if (diff === 0) return `${now} · same as ${before}`;
  return `${now} · ${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than ${before}`;
}

/** "31 of 40 planned (78%) · plan hit 3 days, missed 1 · 1 rest day, 2 without a plan". */
export function plannedLine(p: PlannedDone): string {
  const parts: string[] = [];
  if (p.share === null) parts.push('No approved plans');
  else {
    parts.push(`${p.done} of ${p.planned} planned (${Math.round(p.share * 100)}%)`);
    parts.push(`plan hit ${plural(p.hit, 'day')}, missed ${p.missed}`);
  }
  const other = [
    p.rest > 0 ? plural(p.rest, 'rest day') : null,
    p.freeze > 0 ? plural(p.freeze, 'freeze', 'freezes') : null,
    p.off > 0 ? plural(p.off, 'day off', 'days off') : null,
    p.unplanned > 0 ? `${p.unplanned} without a plan` : null,
  ].filter((s): s is string => s !== null);
  if (other.length > 0) parts.push(other.join(', '));
  return parts.join(' · ');
}

/** "7 postpones, 12 days slipped · 5 automatic". */
export function postponesLine(p: SummaryPeriod['postpones']): string {
  if (p.count === 0) return 'No postpones';
  const head = `${plural(p.count, 'postpone')}, ${plural(p.days, 'day')} slipped`;
  return p.auto > 0 ? `${head} · ${p.auto} automatic` : head;
}

/** "8 of 11 within 25% · tasks take 1.3× the estimate". */
export function estimatesLine(a: Accuracy, range: ReportRange): string {
  if (a.samples === 0 || a.ratio === null) return `No timed tasks this ${periodNoun(range)}`;
  return `${a.within} of ${a.samples} within 25% · tasks take ${a.ratio.toFixed(1)}× the estimate`;
}

/** "Needs 5 timed tasks — 3 so far". */
export function estimatesNote(total: AccuracyReport['total']): string | null {
  return total.enough ? null : `Needs ${MIN_ACCURACY_SAMPLES} timed tasks — ${total.samples} so far`;
}

/** "Yours 5/6 · Learned 2/3 · Default 1/2" (sources with samples only). */
export function sourceSplit(bySource: AccuracyReport['total']['bySource']): string {
  const names: [EstimateSource, string][] = [
    ['owner', 'Yours'],
    ['learned', 'Learned'],
    ['default', 'Default'],
  ];
  return names
    .filter(([s]) => bySource[s].samples > 0)
    .map(([s, name]) => `${name} ${bySource[s].within}/${bySource[s].samples}`)
    .join(' · ');
}

/** "Shared dates kept: 4 of 5". */
export function promisesLine(p: SummaryPeriod['promises']): string {
  return p.due === 0 ? 'No shared dates due' : `Shared dates kept: ${p.kept} of ${p.due}`;
}
