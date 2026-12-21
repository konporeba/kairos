// Ready-by dates the owner shared (S-20, FR-025): the promise each task carries, how it stands
// against the forecast, and the text to copy. Copying a forecast records it; its late end is the
// promised day. Rules mirror the server's sync.apply_ready_by_share_change: the owner only, and
// what was shared never changes, only whether it was ("Not shared").
import type { Confidence, Forecast, ForecastRange } from '@/lib/forecast';
import { addDays } from '@/lib/postponements';
import { isWorkDay, type Settings } from '@/lib/settings';
import type { EntityDef, ServerRow, Source } from '@/lib/sync-model';
import type { Task } from '@/lib/tasks';

export type ReadyByShare = {
  id: string;
  taskId: string;
  /** "YYYY-MM-DD", never after lateOn. */
  earlyOn: string;
  /** "YYYY-MM-DD": the promised day. */
  lateOn: string;
  confidence: Confidence;
  /** ISO. */
  sharedAt: string;
  /** Set by "Not shared". */
  withdrawnAt: string | null;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, Source>;
};

/** The dates and confidence copied from a forecast. */
export type SharedRange = Pick<ForecastRange, 'early' | 'late' | 'confidence'>;

const isConfidence = (value: unknown): value is Confidence => value === 'high' || value === 'medium' || value === 'low';
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

export const readyByShareEntity: EntityDef<ReadyByShare> = {
  name: 'ready_by_share',
  table: 'ready_by_shares',
  columns: 'id, task_id, early_on, late_on, confidence, shared_at, withdrawn_at, field_edited_at, field_source, updated_at',
  fromRow: (row: ServerRow) => ({
    id: row.id as string,
    taskId: row.task_id as string,
    earlyOn: row.early_on as string,
    lateOn: row.late_on as string,
    confidence: isConfidence(row.confidence) ? row.confidence : 'low',
    sharedAt: row.shared_at as string,
    withdrawnAt: (row.withdrawn_at as string | null) ?? null,
    fieldEditedAt: (row.field_edited_at as Record<string, string> | null) ?? {},
    fieldSource: (row.field_source as Record<string, Source> | null) ?? {},
  }),
  fieldToKey: { withdrawn_at: 'withdrawnAt' },
  create: (id, fields) => {
    const { task_id: taskId, early_on: early, late_on: late, confidence, shared_at: sharedAt } = fields;
    if (typeof taskId !== 'string' || !isDay(early) || !isDay(late) || !isConfidence(confidence) || typeof sharedAt !== 'string') return null;
    return {
      id,
      taskId,
      earlyOn: early > late ? late : early,
      lateOn: late,
      confidence,
      sharedAt,
      withdrawnAt: (fields.withdrawn_at as string | null | undefined) ?? null,
    };
  },
  normalise: (row) => row,
  // One small row per share: keep them all, for the promise and later reports.
  keep: () => true,
  fullFetchFilters: () => [],
};

/** The promise on a task: its newest share that was not withdrawn, or null. */
export function activePromise<T extends ReadyByShare>(taskId: string, shares: readonly T[]): T | null {
  let newest: T | null = null;
  for (const s of shares) {
    if (s.taskId !== taskId || s.withdrawnAt !== null) continue;
    // The server and the device may format one instant differently: compare times, not text.
    const diff = newest ? Date.parse(s.sharedAt) - Date.parse(newest.sharedAt) : 1;
    if (!newest || diff > 0 || (diff === 0 && s.id > newest.id)) newest = s;
  }
  return newest;
}

/**
 * How a promise stands. 'tight': only the bad case misses the promised day; 'at-risk': the good
 * case does too; 'missed': the day has passed. Ready on the promised day itself is on time.
 */
export type PromiseStatus = 'on-track' | 'tight' | 'at-risk' | 'missed';

/** The last work day before `day`: when to warn that someone else still holds the work up. */
export function lastWorkDayBefore(day: string, settings: Pick<Settings, 'workDays'>): string {
  let date = addDays(day, -1);
  while (!isWorkDay(date, settings)) date = addDays(date, -1);
  return date;
}

/** `today`: "YYYY-MM-DD". `forecast` is null only for a task that is done or deleted. */
export function promiseStatus(
  promise: Pick<ReadyByShare, 'lateOn'>,
  forecast: Forecast | null,
  today: string,
  settings: Pick<Settings, 'workDays'>,
): PromiseStatus {
  if (!forecast) return 'on-track';
  const day = promise.lateOn;
  if (today > day) return 'missed';
  if (forecast.kind === 'waiting') {
    // Someone else holds it up: warn from the last work day before the promised day.
    return today >= lastWorkDayBefore(day, settings) ? 'at-risk' : 'on-track';
  }
  if (forecast.early === null || forecast.early > day) return 'at-risk';
  if (forecast.kind === 'too-far' || forecast.late > day) return 'tight';
  return 'on-track';
}

export type PromiseInTrouble<T extends Task> = { task: T; promise: ReadyByShare; status: 'at-risk' | 'missed'; forecast: Forecast };

/**
 * What the card on Today lists: open tasks whose promise is at risk or missed, earliest promised
 * day first. A tight one only shows on its task. Only tasks with a promise are forecast.
 */
export function promisesInTrouble<T extends Task>(
  tasks: readonly T[],
  shares: readonly ReadyByShare[],
  forecast: (task: T) => Forecast | null,
  today: string,
  settings: Pick<Settings, 'workDays'>,
): PromiseInTrouble<T>[] {
  const shared = new Set(shares.filter((s) => s.withdrawnAt === null).map((s) => s.taskId));
  const found: PromiseInTrouble<T>[] = [];
  for (const task of tasks) {
    if (!shared.has(task.id) || task.completedAt || task.deletedAt) continue;
    const promise = activePromise(task.id, shares);
    const now = forecast(task);
    if (!promise || !now) continue;
    const status = promiseStatus(promise, now, today, settings);
    if (status === 'at-risk' || status === 'missed') found.push({ task, promise, status, forecast: now });
  }
  return found.sort((a, b) =>
    a.promise.lateOn !== b.promise.lateOn ? (a.promise.lateOn < b.promise.lateOn ? -1 : 1) : a.task.id < b.task.id ? -1 : 1,
  );
}

/** The languages the text can be copied in. */
export type ReadyByLanguage = 'pl' | 'en';

// Fixed words rather than Intl, whose short forms differ between browsers.
const WORDS = {
  pl: {
    // Sunday first, as Date counts.
    days: ['niedz.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'],
    months: ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'],
    confidence: { high: 'wysoka', medium: 'średnia', low: 'niska' },
  },
  en: {
    days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    confidence: { high: 'high', medium: 'medium', low: 'low' },
  },
} as const;

/** "Tue 29 Dec", "wt. 29 grudnia". */
function dayWords(date: string, language: ReadyByLanguage, withMonth = true): string {
  const words = WORDS[language];
  const d = new Date(`${date}T12:00:00Z`);
  return `${words.days[d.getUTCDay()]} ${d.getUTCDate()}${withMonth ? ` ${words.months[d.getUTCMonth()]}` : ''}`;
}

/** The first day of a range, without its month when both days share it. */
const firstDay = (early: string, late: string, language: ReadyByLanguage) =>
  dayWords(early, language, early.slice(0, 7) !== late.slice(0, 7));

/** A day as the app shows it: "Thu 31 Dec". */
export const promisedDay = (date: string): string => dayWords(date, 'en');

/** The range as the app shows it: "Tue 29 – Thu 31 Dec", or one day. */
export function rangeLabel({ early, late }: Pick<SharedRange, 'early' | 'late'>): string {
  return early === late ? promisedDay(late) : `${firstDay(early, late, 'en')} – ${promisedDay(late)}`;
}

/**
 * Whether "Set due" to the promised day makes sense: the task has no due date or a later one,
 * and the day has not passed and is not before the task's own start.
 */
export function canSetDue(task: Pick<Task, 'dueDate' | 'startDate'>, day: string, today: string): boolean {
  return (task.dueDate === null || task.dueDate > day) && day >= today && (task.startDate === null || task.startDate <= day);
}

/** The sentence for a client, e.g. "Contract: ready between Tue 29 and Thu 31 Dec (medium confidence)". */
export function readyByText(title: string, { early, late, confidence }: SharedRange, language: ReadyByLanguage): string {
  const sure = WORDS[language].confidence[confidence];
  const day = (date: string) => dayWords(date, language);
  const from = firstDay(early, late, language);
  if (language === 'pl') {
    const when = early === late ? `gotowe: ${day(late)}` : `gotowe między ${from} a ${day(late)}`;
    return `${title}: ${when} (pewność: ${sure})`;
  }
  const when = early === late ? `ready on ${day(late)}` : `ready between ${from} and ${day(late)}`;
  return `${title}: ${when} (${sure} confidence)`;
}
