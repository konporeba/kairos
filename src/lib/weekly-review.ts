// The weekly review's rules (S-27), pure and unit-tested: which week to show, when its summary
// is made, what slipped, the headline and the Today banner. The slipped rule mirrors
// sync.week_review_figures (pinned by identically named cases in
// supabase/tests/weekly_review.test.sql); the wins and their order come from the server only. The
// headline mirrors weeklyHeadline in supabase/functions/send-reminders/send.ts.
import { addDays, daysBetween, type Postponement } from '@/lib/postponements';
import { safeTimeZone, zonedInstant } from '@/lib/reminders';
import type { Settings } from '@/lib/settings';
import type { Task } from '@/lib/tasks';
import { type DueFollowUp, followUpsDue } from '@/lib/waiting';
import type { WeekFigures, WeeklyReview } from '@/lib/weekly-reviews';

type ReviewSettings = Pick<Settings, 'reviewDay' | 'reviewTime' | 'timeZone'>;

/** The calendar day ("YYYY-MM-DD") of an instant in a time zone. */
export function dayIn(at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: safeTimeZone(timeZone), year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    typeof at === 'string' ? new Date(at) : at,
  );
}

/** The Monday of the Mon–Sun week holding a day. */
export function mondayOf(day: string): string {
  const iso = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
  return addDays(day, 1 - iso);
}

/** When a week's summary is made: its review day at the review time, in the owner's zone (sync.review_moment). */
export function summaryMoment(weekStart: string, settings: ReviewSettings): Date {
  return zonedInstant(addDays(weekStart, settings.reviewDay - 1), settings.reviewTime, safeTimeZone(settings.timeZone));
}

/**
 * The week the review shows: the Mon–Sun week holding the latest summary moment that has passed
 * (so a Monday after a skipped Sunday still reviews last week). Before any summary exists, this
 * week, "so far". `soFar`: the week is not over yet.
 */
export function reviewWeek(now: Date, settings: ReviewSettings, reviews: readonly Pick<WeeklyReview, 'summarisedAt'>[]): { weekStart: string; soFar: boolean } {
  const today = dayIn(now, settings.timeZone);
  const thisWeek = mondayOf(today);
  if (!reviews.some((r) => r.summarisedAt !== null)) return { weekStart: thisWeek, soFar: true };
  const weekStart = summaryMoment(thisWeek, settings).getTime() <= now.getTime() ? thisWeek : addDays(thisWeek, -7);
  return { weekStart, soFar: today <= addDays(weekStart, 6) };
}

/** A task that counts on its own: no parent, itself, or a parent the device knows was deleted. */
function topLevel(task: Task, byId: Map<string, Task>): boolean {
  if (!task.parentId || task.parentId === task.id) return true;
  return !!byId.get(task.parentId)?.deletedAt;
}

export type Slipped<T extends Task = Task> = { task: T; count: number; days: number };

/**
 * Open top-level tasks postponed (by the owner or the roll-over) on a day of the week, most
 * postpones in the week first, then days slipped, then title, then id (sync.week_review_figures).
 * A chronic task not postponed that week and an undated task that was planned and missed are
 * not slipped.
 */
export function slippedTasks<T extends Task>(
  tasks: readonly T[],
  postponements: readonly Postponement[],
  weekStart: string,
  timeZone: string,
): Slipped<T>[] {
  const weekEnd = addDays(weekStart, 6);
  const byId = new Map<string, Task>(tasks.map((t) => [t.id, t]));
  const tally = new Map<string, { count: number; days: number }>();
  for (const p of postponements) {
    const day = dayIn(p.createdAt, timeZone);
    if (day < weekStart || day > weekEnd) continue;
    const t = tally.get(p.taskId) ?? { count: 0, days: 0 };
    t.count += 1;
    t.days += daysBetween(p.fromDate, p.toDate);
    tally.set(p.taskId, t);
  }
  const out: Slipped<T>[] = [];
  for (const task of tasks) {
    const t = tally.get(task.id);
    if (!t || task.completedAt || task.deletedAt || !topLevel(task, byId)) continue;
    out.push({ task, ...t });
  }
  return out.sort(
    (a, b) => b.count - a.count || b.days - a.days || cmp(a.task.title, b.task.title) || cmp(a.task.id, b.task.id),
  );
}

/** Byte order, as Postgres compares text in the C collation. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Follow-ups whose day has passed (not due today): the summary's late_follow_ups. */
export function lateFollowUps<T extends Task>(tasks: T[], today: string): DueFollowUp<T>[] {
  return followUpsDue(tasks, today).filter((f) => f.daysLate > 0);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "4 Jan" for a "YYYY-MM-DD". */
export function shortDate(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "Week of 4 Jan". */
export function weekTitle(weekStart: string): string {
  return `Week of ${shortDate(weekStart)}`;
}

/**
 * "Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped" (the push's words). The plan part
 * needs a closed day with an approved plan, the slipped part a slipped task.
 */
export function headline(figures: Pick<WeekFigures, 'weekStart' | 'completed' | 'planned' | 'slippedTotal'>): string {
  const parts = [`${figures.completed} done`];
  const judged = figures.planned.hit + figures.planned.missed;
  if (judged > 0) parts.push(`plan hit ${figures.planned.hit}/${judged} days`);
  if (figures.slippedTotal > 0) parts.push(`${figures.slippedTotal} slipped`);
  return `${weekTitle(figures.weekStart)}: ${parts.join(' · ')}`;
}

/** "Sun 18:00": when a summary was made, for "as of …". */
export function asOfLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: safeTimeZone(timeZone), weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(iso))
    .replace(',', '');
}

/**
 * The review to announce on Today: the shown week's, once its summary is made and until it is
 * finished (or the next summary's moment moves the shown week on).
 */
export function reviewBanner<R extends WeeklyReview>(now: Date, settings: ReviewSettings, reviews: readonly R[]): R | null {
  const { weekStart } = reviewWeek(now, settings, reviews);
  const review = reviews.find((r) => r.weekStart === weekStart);
  return review && review.summarisedAt && !review.finishedAt ? review : null;
}

/** "Reviews: 5 of the last 8 weeks": finished among the newest summarised weeks (up to `lastWeeks`). */
export function reviewedCount(reviews: readonly Pick<WeeklyReview, 'weekStart' | 'summarisedAt' | 'finishedAt'>[], lastWeeks = 8): { reviewed: number; of: number } {
  const weeks = reviews
    .filter((r) => r.summarisedAt !== null)
    .sort((a, b) => cmp(b.weekStart, a.weekStart))
    .slice(0, lastWeeks);
  return { reviewed: weeks.filter((r) => r.finishedAt !== null).length, of: weeks.length };
}

/** "Reviews: 5 of the last 8 weeks" / "Reviews: 1 of the last 1 week"; null before any summary. */
export function reviewedLine(count: { reviewed: number; of: number }): string | null {
  if (count.of === 0) return null;
  return `Reviews: ${count.reviewed} of the last ${count.of} ${count.of === 1 ? 'week' : 'weeks'}`;
}
