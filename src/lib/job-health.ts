/**
 * Scheduled-job health (pure rules, unit-tested). Every scheduled job records each finished
 * run in `public.job_runs` and is listed in `JOBS`; Kairos warns when a job's latest run
 * failed or no successful run happened within its interval plus grace.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export type JobDefinition = {
  /** `job_runs.job_name` */
  name: string;
  /** Shown to the owner. */
  label: string;
  /** How often the job is expected to succeed. */
  intervalMs: number;
  /** Extra slack before a missing success counts as overdue. */
  graceMs: number;
};

/** The jobs that should be running. Add every new scheduled job here. */
export const JOBS: readonly JobDefinition[] = [
  { name: 'nightly-backup', label: 'Nightly backup', intervalMs: 24 * HOUR_MS, graceMs: 2 * HOUR_MS },
  // S-04: sorts captures the device did not get sorted (app closed, offline, AI was down).
  { name: 'ai-sort-sweep', label: 'AI sorting', intervalMs: 5 * MINUTE_MS, graceMs: 30 * MINUTE_MS },
  // S-06: moves overdue open tasks to today after the owner's midnight, counting each as a postponement.
  { name: 'rollover', label: 'Overdue roll-over', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS },
  // S-10: checks every minute for reminders to send; writes a heartbeat every 10 minutes.
  { name: 'reminders', label: 'Reminders', intervalMs: 10 * MINUTE_MS, graceMs: 20 * MINUTE_MS },
  // S-12: reads new Wispr Flow meetings and pasted notes, and turns their action items into tasks.
  { name: 'meeting-notes', label: 'Meeting notes', intervalMs: 10 * MINUTE_MS, graceMs: 30 * MINUTE_MS },
  // S-22: closes each day after the owner's midnight (plan result, streak, freezes) and carries
  // undated tasks captured that day to the next work day.
  { name: 'close-day', label: 'Plan streak', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS },
  // S-27: makes the weekly summary at the owner's review day and time and pushes it; checks every
  // 5 minutes, writes a heartbeat on the hour.
  { name: 'weekly-summary', label: 'Weekly summary', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS },
  // S-28: researches runs the app didn't finish (app closed, call dropped); writes a heartbeat
  // every 5 minutes, even with nothing to research.
  { name: 'research-sweep', label: 'Research', intervalMs: 5 * MINUTE_MS, graceMs: 30 * MINUTE_MS },
  // S-15: nightly at 03:30 UTC, deletes attachment files removed over 30 days ago and left-over uploads.
  { name: 'attachments-purge', label: 'Attachment clean-up', intervalMs: 24 * HOUR_MS, graceMs: 2 * HOUR_MS },
  // S-14: reads captured photos the app didn't get read (app closed, call dropped, captured
  // offline); writes a heartbeat every 5 minutes, even with nothing to read.
  { name: 'photo-reading', label: 'Photo reading', intervalMs: 5 * MINUTE_MS, graceMs: 30 * MINUTE_MS },
];

export type JobRun = {
  jobName: string;
  status: 'ok' | 'failed';
  detail: string | null;
  finishedAt: Date;
};

export type JobState = 'ok' | 'failed' | 'overdue';

export type JobHealth = {
  state: JobState;
  /** Most recent successful run, or null if the job never succeeded. */
  lastOkAt: Date | null;
  /** The failing run's reason, when `state` is `failed`. */
  detail?: string;
};

/**
 * Failed wins: the newest run (by `finishedAt`) failed → `failed`. Otherwise no successful
 * run, or the last one is more than `intervalMs + graceMs` old (strictly) → `overdue`.
 * Runs of other jobs and the input order are ignored.
 */
export function jobHealth(job: JobDefinition, runs: readonly JobRun[], now: Date): JobHealth {
  const own = runs
    .filter((run) => run.jobName === job.name)
    .sort((a, b) => b.finishedAt.getTime() - a.finishedAt.getTime());

  const lastOk = own.find((run) => run.status === 'ok');
  const lastOkAt = lastOk ? lastOk.finishedAt : null;
  const latest = own[0];

  if (latest?.status === 'failed') {
    return { state: 'failed', lastOkAt, detail: latest.detail ?? undefined };
  }
  if (!lastOkAt || now.getTime() - lastOkAt.getTime() > job.intervalMs + job.graceMs) {
    return { state: 'overdue', lastOkAt };
  }
  return { state: 'ok', lastOkAt };
}

const dayLabel = (date: Date, locale?: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(date);

/**
 * Why the run log couldn't be read. `offline` (no response: no network, timeout; postgrest-js
 * reports these as status 0) says nothing about the jobs. `server` (the server answered with an
 * error, e.g. a missing table or a broken grant) means the check itself is broken and must not
 * pass for "all ok".
 */
export type JobCheckProblem = 'offline' | 'server';

export function jobCheckProblem(httpStatus: number | undefined): JobCheckProblem {
  return !httpStatus ? 'offline' : 'server';
}

/** One-line warning for Today, or null when the job is ok. */
export function jobWarning(job: JobDefinition, health: JobHealth, locale?: string): string | null {
  if (health.state === 'ok') return null;
  if (health.state === 'failed') {
    return health.detail ? `${job.label} failed: ${health.detail}` : `${job.label} failed`;
  }
  return health.lastOkAt
    ? `${job.label} hasn't run since ${dayLabel(health.lastOkAt, locale)}`
    : `${job.label} has never run`;
}
