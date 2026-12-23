import { JOBS, jobCheckProblem, jobHealth, jobWarning, type JobDefinition, type JobRun } from '@/lib/job-health';

const HOUR_MS = 60 * 60 * 1000;
const job: JobDefinition = { name: 'nightly-backup', label: 'Nightly backup', intervalMs: 24 * HOUR_MS, graceMs: 2 * HOUR_MS };
const now = new Date('2026-12-14T08:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const run = (status: JobRun['status'], finishedAt: Date, detail: string | null = null, jobName = job.name): JobRun => ({
  jobName,
  status,
  detail,
  finishedAt,
});

describe('JOBS', () => {
  it('registers the nightly backup: every 24 h with 2 h grace', () => {
    expect(JOBS).toContainEqual(job);
  });

  it('registers the overdue roll-over: hourly with 2 h grace', () => {
    expect(JOBS).toContainEqual({ name: 'rollover', label: 'Overdue roll-over', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS });
  });

  it('lists the meeting-notes job (S-12)', () => {
    expect(JOBS).toContainEqual({ name: 'meeting-notes', label: 'Meeting notes', intervalMs: 10 * 60_000, graceMs: 30 * 60_000 });
  });

  it('lists the close-day job (S-22): hourly with 2 h grace', () => {
    expect(JOBS).toContainEqual({ name: 'close-day', label: 'Plan streak', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS });
  });

  it('lists the research sweep (S-28): every 5 minutes with 30 min grace', () => {
    expect(JOBS).toContainEqual({ name: 'research-sweep', label: 'Research', intervalMs: 5 * 60_000, graceMs: 30 * 60_000 });
  });

  it('lists the weekly-summary job (S-27): hourly heartbeat with 2 h grace', () => {
    expect(JOBS).toContainEqual({ name: 'weekly-summary', label: 'Weekly summary', intervalMs: HOUR_MS, graceMs: 2 * HOUR_MS });
  });

  it('lists the reminders job (S-10)', () => {
    expect(JOBS).toContainEqual({ name: 'reminders', label: 'Reminders', intervalMs: 10 * 60_000, graceMs: 20 * 60_000 });
  });

  it('lists the attachment clean-up (S-15): nightly with 2 h grace', () => {
    expect(JOBS).toContainEqual({ name: 'attachments-purge', label: 'Attachment clean-up', intervalMs: 24 * HOUR_MS, graceMs: 2 * HOUR_MS });
  });

  it('lists the photo reading sweep (S-14): every 5 minutes with 30 min grace', () => {
    expect(JOBS).toContainEqual({ name: 'photo-reading', label: 'Photo reading', intervalMs: 5 * 60_000, graceMs: 30 * 60_000 });
  });

  it('has unique job names', () => {
    expect(new Set(JOBS.map((j) => j.name)).size).toBe(JOBS.length);
  });
});

describe('jobHealth', () => {
  it('is overdue when the job never ran', () => {
    expect(jobHealth(job, [], now)).toEqual({ state: 'overdue', lastOkAt: null });
  });

  it('is ok when the last success is within interval + grace', () => {
    const at = ago(5 * HOUR_MS);
    expect(jobHealth(job, [run('ok', at)], now)).toEqual({ state: 'ok', lastOkAt: at });
  });

  it('is still ok at exactly interval + grace', () => {
    expect(jobHealth(job, [run('ok', ago(26 * HOUR_MS))], now).state).toBe('ok');
  });

  it('is overdue 1 ms after interval + grace', () => {
    expect(jobHealth(job, [run('ok', ago(26 * HOUR_MS + 1))], now).state).toBe('overdue');
  });

  it('is failed when the newest run failed after an earlier success, with its reason', () => {
    const okAt = ago(20 * HOUR_MS);
    expect(jobHealth(job, [run('ok', okAt), run('failed', ago(HOUR_MS), 'restore check')], now)).toEqual({
      state: 'failed',
      lastOkAt: okAt,
      detail: 'restore check',
    });
  });

  it('is ok when a newer success follows a failure', () => {
    expect(jobHealth(job, [run('failed', ago(3 * HOUR_MS), 'dump'), run('ok', ago(HOUR_MS))], now).state).toBe('ok');
  });

  it('reports failed rather than overdue when both apply', () => {
    const health = jobHealth(job, [run('ok', ago(50 * HOUR_MS)), run('failed', ago(30 * HOUR_MS), 'offsite copy')], now);
    expect(health.state).toBe('failed');
    expect(health.detail).toBe('offsite copy');
  });

  it('reports failed when the job only ever failed', () => {
    expect(jobHealth(job, [run('failed', ago(HOUR_MS))], now)).toEqual({ state: 'failed', lastOkAt: null, detail: undefined });
  });

  it('decides by finishedAt, not input order', () => {
    const runs = [run('ok', ago(HOUR_MS)), run('failed', ago(10 * HOUR_MS), 'dump')];
    expect(jobHealth(job, runs, now).state).toBe('ok');
    expect(jobHealth(job, [...runs].reverse(), now).state).toBe('ok');
  });

  it('ignores runs of other jobs', () => {
    expect(jobHealth(job, [run('failed', ago(HOUR_MS), 'boom', 'morning-plan')], now)).toEqual({
      state: 'overdue',
      lastOkAt: null,
    });
  });
});

describe('jobWarning', () => {
  it('says nothing when the job is ok', () => {
    expect(jobWarning(job, { state: 'ok', lastOkAt: ago(HOUR_MS) }, 'en-GB')).toBeNull();
  });

  it('names the failing step', () => {
    expect(jobWarning(job, { state: 'failed', lastOkAt: null, detail: 'restore check' }, 'en-GB')).toBe(
      'Nightly backup failed: restore check',
    );
  });

  it('handles a failure without a reason', () => {
    expect(jobWarning(job, { state: 'failed', lastOkAt: null }, 'en-GB')).toBe('Nightly backup failed');
  });

  it('gives the day of the last success when overdue', () => {
    expect(jobWarning(job, { state: 'overdue', lastOkAt: new Date('2026-12-12T02:10:00Z') }, 'en-GB')).toBe(
      "Nightly backup hasn't run since 12 Dec",
    );
  });

  it('says when the job has never run', () => {
    expect(jobWarning(job, { state: 'overdue', lastOkAt: null }, 'en-GB')).toBe('Nightly backup has never run');
  });
});

describe('jobCheckProblem', () => {
  it('treats no response (offline, timeout) as offline', () => {
    expect(jobCheckProblem(0)).toBe('offline');
    expect(jobCheckProblem(undefined)).toBe('offline');
  });

  it('treats any server answer as a broken check', () => {
    expect(jobCheckProblem(404)).toBe('server'); // table missing (migration not applied)
    expect(jobCheckProblem(401)).toBe('server');
    expect(jobCheckProblem(500)).toBe('server');
    expect(jobCheckProblem(200)).toBe('server'); // answered, but no data
  });
});
