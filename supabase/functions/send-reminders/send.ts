// What send-reminders does, without I/O: build the notification payload and send it to each
// of an owner's devices, recording what happened to each (S-10). index.ts supplies the deps.
import { buildPush, pushResult, type PushOptions, type PushRequest, type Subscription, type VapidKey } from '../_shared/webpush.ts';

export type DeviceRow = Subscription & { id: string; label: string };
export type DeviceResult = { id: string; label: string; ok: boolean; status: number; gone: boolean; reason?: string };

/** A push service's answer: the HTTP status, and why it refused when it says so. */
export type PushReply = { status: number; reason?: string };

export type SendDeps = {
  devices(owner: string): Promise<DeviceRow[]>;
  key(): Promise<VapidKey>;
  /** POSTs the request; rejects when the push service could not be reached. */
  post(request: PushRequest): Promise<PushReply>;
  succeeded(id: string): Promise<void>;
  failed(id: string): Promise<void>;
  remove(id: string): Promise<void>;
};

/**
 * A Declarative Web Push message (WebKit, iOS 18.4+): Safari shows it even if the service
 * worker does not run; other browsers hand the same JSON to the worker, which shows it.
 * `navigate` must be an absolute https URL of the app.
 */
export type Notification = { title: string; body?: string; navigate: string; tag?: string };

export function declarative(n: Notification) {
  return { web_push: 8030, notification: { lang: 'en', dir: 'ltr', ...n } };
}

export function testNotification(appUrl: string): Notification {
  return { title: 'Kairos test', body: 'Reminders work on this device.', navigate: `${appUrl}/account`, tag: 'kairos-test' };
}

/** The app's address for links in notifications: KAIROS_APP_URL, else production. */
export function appUrlFrom(env: string | undefined): string {
  const url = (env ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url) ? url : 'https://kairos.konporeba.workers.dev';
}

/**
 * Sends one notification to every device of the owner. A device the push service says is gone
 * (404/410) is removed; any other failure is counted on the device and reported.
 */
export async function sendToOwner(deps: SendDeps, owner: string, n: Notification, options: PushOptions): Promise<DeviceResult[]> {
  const devices = await deps.devices(owner);
  if (devices.length === 0) return [];
  const key = await deps.key();
  const results: DeviceResult[] = [];
  for (const device of devices) {
    let reply: PushReply;
    try {
      reply = await deps.post(await buildPush(key, device, declarative(n), options));
    } catch {
      reply = { status: 0 };
    }
    const result = pushResult(reply.status);
    if (result.ok) await deps.succeeded(device.id);
    else if (result.gone) await deps.remove(device.id);
    else await deps.failed(device.id);
    results.push({ id: device.id, label: device.label, ...result, ...(!result.ok && reply.reason ? { reason: reply.reason } : {}) });
  }
  return results;
}

/** "400 BadWebPushTopic", "503" or "no reply". */
const failure = (r: DeviceResult) => (r.status ? [r.status, r.reason].filter(Boolean).join(' ') : 'no reply');

// --- Sweep: deliver what the reminders job claimed --------------------------------------------

/**
 * kind: a task reminder (S-10), a waiting task's follow-up (S-11), the end-of-day wrap-up (S-22,
 * no task), the weekly summary (S-27, no task) or a habit not yet done (S-24, habit_id, no task).
 */
export type Claim = {
  id: number;
  owner_id: string;
  task_id: string | null;
  habit_id?: string | null;
  kind: 'reminder' | 'follow_up' | 'wrap_up' | 'weekly_summary' | 'habit';
  fire_at: string;
};

/** A habit on a day as sync.habit_standing has it (S-24): `due` = the reminder should go. */
export type HabitState = { name: string; due: boolean; weekly: boolean; count: number; target: number; week_done: number; quota: number };

/** The week's review row as the weekly-summary push needs it (S-27). */
export type WeeklyReviewState = { finished: boolean; figures: unknown };

/** A day's wrap-up state (S-22): already wrapped up, or a day off. */
export type WrapUpState = { wrapped: boolean; dayOff: boolean };
export type ReminderTask = {
  id: string;
  title: string;
  due_date: string | null;
  due_time: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  /** S-11: who the owner waits on, and the follow-up day. */
  waiting_for?: string | null;
  follow_up_on?: string | null;
};

export type SweepDeps = SendDeps & {
  claimed(): Promise<Claim[]>;
  tasks(ids: string[]): Promise<ReminderTask[]>;
  /** The owner's day plan for a date: whether it was wrapped up or marked off (S-22). */
  wrapUpState(owner: string, date: string): Promise<WrapUpState>;
  /** The owner's weekly review row for a week (Monday "YYYY-MM-DD"), or null when there is none (S-27). */
  weeklyReview(owner: string, weekStart: string): Promise<WeeklyReviewState | null>;
  /** A habit's standing on a day, or null when the habit is gone (S-24). */
  habitState(habitId: string, day: string): Promise<HabitState | null>;
  timeZone(owner: string): Promise<string | undefined>;
  /** 'claimed' leaves it for the job to retry (it gives up after 3 attempts). */
  finish(id: number, status: 'sent' | 'claimed', detail: string): Promise<void>;
  logRun(owner: string, status: 'ok' | 'failed', detail: string): Promise<void>;
  /** Owners with claims waiting: who to tell when the sweep fails before it knows its claims. */
  pendingOwners(): Promise<string[]>;
  today(timeZone?: string): string;
  appUrl: string;
};

function addDay(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The notification for a task's reminder: its title, and when it is due in words. */
export function reminderNotification(task: ReminderTask, today: string, appUrl: string): Notification {
  const time = task.due_time ? task.due_time.slice(0, 5) : null;
  let when: string;
  if (!task.due_date) when = 'Reminder';
  else if (task.due_date === today) when = time ? `Due ${time}` : 'Due today';
  else if (task.due_date === addDay(today, 1)) when = time ? `Due tomorrow ${time}` : 'Due tomorrow';
  else if (task.due_date < today) when = 'Overdue';
  else {
    const [y, m, d] = task.due_date.split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    when = `Due ${day}${time ? ` ${time}` : ''}`;
  }
  return { title: task.title || 'Kairos reminder', body: when, navigate: `${appUrl}/task/${task.id}`, tag: `reminder-${task.id}` };
}

/** "Follow up with Anna", the task's title: a waiting task's follow-up day came (S-11). */
export function followUpNotification(task: ReminderTask, appUrl: string): Notification {
  return {
    title: task.waiting_for ? `Follow up with ${task.waiting_for}` : 'Follow up',
    body: task.title || 'A task you are waiting on',
    navigate: `${appUrl}/task/${task.id}`,
    tag: `follow-${task.id}`,
  };
}

/** "Time to wrap up your day" (S-22): opens Today with the wrap-up. One per day (its tag). */
export function wrapUpNotification(day: string, appUrl: string): Notification {
  return {
    title: 'Time to wrap up your day',
    body: "See what's done and move the rest to your next work day.",
    navigate: `${appUrl}/?wrapup=1`,
    tag: `wrap-up-${day}`,
  };
}

/**
 * "Read" — "Not done yet today" / "3 of 8 today" / "2 of 3 this week" (S-24): opens the Habits
 * screen. One per habit and day (its tag).
 */
export function habitNotification(habitId: string, day: string, state: HabitState, appUrl: string): Notification {
  const body = state.weekly
    ? `${state.week_done} of ${state.quota} this week`
    : state.target > 1
      ? `${state.count} of ${state.target} today`
      : 'Not done yet today';
  return { title: state.name || 'Habit', body, navigate: `${appUrl}/habits`, tag: `habit-${habitId}-${day}` };
}

/** The Monday of the Mon–Sun week holding a day ("YYYY-MM-DD"). */
export function weekStartOf(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const iso = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return addDay(day, 1 - iso);
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/**
 * The weekly summary's headline from its figures (S-27), the same words as `headline` on the
 * device (src/lib/weekly-review.ts): "Week of 4 Jan: 23 done · plan hit 4/5 days · 6 slipped".
 * The plan part needs a closed day with an approved plan, the slipped part a slipped task.
 */
export function weeklyHeadline(figures: unknown): string {
  const f = (figures ?? {}) as Record<string, unknown>;
  const planned = (f.planned ?? {}) as Record<string, unknown>;
  const start = typeof f.week_start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f.week_start) ? f.week_start : null;
  const parts = [`${count(f.completed)} done`];
  const judged = count(planned.hit) + count(planned.missed);
  if (judged > 0) parts.push(`plan hit ${count(planned.hit)}/${judged} days`);
  if (count(f.slipped_total) > 0) parts.push(`${count(f.slipped_total)} slipped`);
  if (!start) return parts.join(' · ');
  const [y, m, d] = start.split('-').map(Number);
  const label = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `Week of ${label}: ${parts.join(' · ')}`;
}

/** "Weekly review" (S-27): the week's headline; opens the review. One per week (its tag). */
export function weeklySummaryNotification(weekStart: string, figures: unknown, appUrl: string): Notification {
  return {
    title: 'Weekly review',
    body: `${weeklyHeadline(figures)}. Review and plan next week.`,
    navigate: `${appUrl}/weekly-review`,
    tag: `weekly-review-${weekStart}`,
  };
}

/**
 * The calendar day of an instant in a time zone. Warsaw when the zone is unknown or invalid,
 * like `sync.owner_time_zone`, so a follow-up the job claimed is never judged moved (review F5).
 */
export function dayIn(iso: string, timeZone?: string): string {
  const format = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  try {
    return format(timeZone || 'Europe/Warsaw');
  } catch {
    return format('Europe/Warsaw');
  }
}

/** Why a claimed moment is no longer due, or null when it is. */
function stale(claim: Claim, task: ReminderTask | undefined, zone: string | undefined): string | null {
  if (!task || task.completed_at || task.deleted_at) return 'Skipped: the task was done or deleted';
  if (claim.kind === 'follow_up' && (!task.waiting_for || task.follow_up_on !== dayIn(claim.fire_at, zone))) {
    return 'Skipped: no longer due (not waiting, or the follow-up moved)';
  }
  return null;
}

export type SweepReport = { sent: number; skipped: number; retry: number };

/**
 * Delivers every claimed reminder to all of its owner's devices. A task done or deleted since
 * is skipped; with no device, the reminder only shows in "Due now". When every device failed
 * (and was not gone), the claim stays for the job to retry. One job_runs row per owner.
 */
export async function sweepReminders(deps: SweepDeps): Promise<SweepReport> {
  let claims: Claim[] | null = null;
  let tasks: Map<string, ReminderTask>;
  const report: SweepReport = { sent: 0, skipped: 0, retry: 0 };
  try {
    claims = await deps.claimed();
    if (claims.length === 0) return report;
    const ids = [...new Set(claims.flatMap((c) => (c.task_id ? [c.task_id] : [])))];
    tasks = new Map((ids.length > 0 ? await deps.tasks(ids) : []).map((t) => [t.id, t]));
  } catch (error) {
    // A crash before sending is a failed run with its reason, not a silent gap (review F6).
    const owners = claims ? [...new Set(claims.map((c) => c.owner_id))] : await deps.pendingOwners().catch(() => []);
    const why = error instanceof Error ? error.message : String(error);
    for (const owner of owners) await deps.logRun(owner, 'failed', `Sweep failed: ${why}`.slice(0, 500));
    throw error;
  }
  const owners = new Map<string, { sent: number; retry: number; partial: number; partialDetail?: string; error?: string }>();

  for (const claim of claims) {
    const tally = owners.get(claim.owner_id) ?? { sent: 0, retry: 0, partial: 0 };
    owners.set(claim.owner_id, tally);
    try {
      if (claim.kind === 'habit') {
        // Re-checked now: a check-in, an archive or a day off since the claim skips it.
        const day = dayIn(claim.fire_at, await deps.timeZone(claim.owner_id));
        const state = claim.habit_id ? await deps.habitState(claim.habit_id, day) : null;
        if (!claim.habit_id || !state || !state.due) {
          await deps.finish(claim.id, 'sent', 'Skipped: the habit is done, not due today, or gone');
          report.skipped++;
          continue;
        }
        const n = habitNotification(claim.habit_id, day, state, deps.appUrl);
        const results = await sendToOwner(deps, claim.owner_id, n, {
          ttl: 3600,
          urgency: 'normal',
          topic: `h${claim.habit_id.replace(/-/g, '')}`.slice(0, 32),
        });
        const delivered = results.filter((r) => r.ok).length;
        if (delivered > 0 || results.every((r) => r.gone)) {
          await deps.finish(claim.id, 'sent', delivered > 0 ? `Delivered to ${delivered} of ${results.length} devices` : 'No devices: shown on Today only');
          report.sent++;
          tally.sent++;
        } else {
          await deps.finish(claim.id, 'claimed', `Not delivered (${results.map(failure).join(', ')}); will retry`);
          report.retry++;
          tally.retry++;
        }
        continue;
      }
      if (claim.kind === 'wrap_up' || claim.kind === 'weekly_summary') {
        // The owner's day or week, not a task's: skipped when it was wrapped up or marked off
        // since (wrap-up), or when the week's review is already finished (weekly summary).
        const day = dayIn(claim.fire_at, await deps.timeZone(claim.owner_id));
        let n: Notification;
        let topic: string;
        if (claim.kind === 'wrap_up') {
          const state = await deps.wrapUpState(claim.owner_id, day);
          if (state.wrapped || state.dayOff) {
            await deps.finish(claim.id, 'sent', 'Skipped: the day is already wrapped up or off');
            report.skipped++;
            continue;
          }
          n = wrapUpNotification(day, deps.appUrl);
          topic = `w${day.replace(/-/g, '')}`;
        } else {
          const week = weekStartOf(day);
          const review = await deps.weeklyReview(claim.owner_id, week);
          if (!review || review.finished) {
            await deps.finish(claim.id, 'sent', review ? 'Skipped: the review is already finished' : 'Skipped: no summary for the week');
            report.skipped++;
            continue;
          }
          n = weeklySummaryNotification(week, review.figures, deps.appUrl);
          topic = `s${week.replace(/-/g, '')}`;
        }
        const results = await sendToOwner(deps, claim.owner_id, n, { ttl: 3600, urgency: 'normal', topic });
        const delivered = results.filter((r) => r.ok).length;
        if (delivered > 0 || results.every((r) => r.gone)) {
          await deps.finish(claim.id, 'sent', delivered > 0 ? `Delivered to ${delivered} of ${results.length} devices` : 'No devices: shown on Today only');
          report.sent++;
          tally.sent++;
        } else {
          await deps.finish(claim.id, 'claimed', `Not delivered (${results.map(failure).join(', ')}); will retry`);
          report.retry++;
          tally.retry++;
        }
        continue;
      }
      const task = claim.task_id ? tasks.get(claim.task_id) : undefined;
      const zone = task ? await deps.timeZone(claim.owner_id) : undefined;
      const skip = stale(claim, task, zone);
      if (skip || !task) {
        await deps.finish(claim.id, 'sent', skip ?? 'Skipped: the task was done or deleted');
        report.skipped++;
        continue;
      }
      const followUp = claim.kind === 'follow_up';
      const n = followUp ? followUpNotification(task, deps.appUrl) : reminderNotification(task, deps.today(zone), deps.appUrl);
      // A separate topic, so a follow-up never replaces a reminder still waiting on the device.
      const results = await sendToOwner(deps, claim.owner_id, n, {
        ttl: 3600,
        urgency: 'high',
        topic: `${followUp ? 'f' : 'r'}${task.id.replace(/-/g, '')}`.slice(0, 32),
      });
      const delivered = results.filter((r) => r.ok).length;
      const live = results.filter((r) => !r.gone).length;
      if (delivered > 0 || live === 0) {
        await deps.finish(claim.id, 'sent', delivered > 0 ? `Delivered to ${delivered} of ${results.length} devices` : 'No devices: shown in Due now only');
        report.sent++;
        tally.sent++;
        // Delivered somewhere, but a device still subscribed failed: the run says so (review F7).
        const failing = results.filter((r) => !r.ok && !r.gone);
        if (delivered > 0 && failing.length > 0) {
          tally.partial++;
          tally.partialDetail = failing.map((r) => `${r.label} (${failure(r)})`).join(', ');
        }
      } else {
        const statuses = results.map(failure).join(', ');
        await deps.finish(claim.id, 'claimed', `Not delivered (${statuses}); will retry`);
        report.retry++;
        tally.retry++;
      }
    } catch (error) {
      tally.retry++;
      report.retry++;
      tally.error = error instanceof Error ? error.message : String(error);
    }
  }

  for (const [owner, tally] of owners) {
    if (tally.retry > 0) {
      const why = tally.error ? `: ${tally.error}` : '';
      await deps.logRun(owner, 'failed', `${tally.retry} reminder${tally.retry === 1 ? '' : 's'} not delivered yet${why}`.slice(0, 500));
    } else if (tally.partial > 0) {
      await deps.logRun(
        owner,
        'failed',
        `Sent ${tally.sent} reminder${tally.sent === 1 ? '' : 's'}, but not to every device: ${tally.partialDetail}`.slice(0, 500),
      );
    } else if (tally.sent > 0) {
      await deps.logRun(owner, 'ok', `Sent ${tally.sent} reminder${tally.sent === 1 ? '' : 's'}`);
    }
  }
  return report;
}
