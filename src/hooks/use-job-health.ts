import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { JOBS, jobHealth, type JobDefinition, type JobHealth, type JobRun } from '@/lib/job-health';
import { supabase } from '@/lib/supabase';

/** Plenty to find each job's latest run and latest success. */
const RUNS_PER_JOB = 20;
/** A stalled network ends in `error` instead of loading forever. */
const TIMEOUT_MS = 10_000;

export type JobHealthState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; jobs: { job: JobDefinition; health: JobHealth }[] };

/**
 * Health of every registered job, from the owner's recent `job_runs`. Refreshes when the app
 * returns to the foreground. A failed read (e.g. offline) is `error`, never a job failure.
 */
export function useJobHealth(): JobHealthState {
  const [state, setState] = useState<JobHealthState>({ status: 'loading' });

  const load = useCallback(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let result;
    try {
      result = await supabase
        .from('job_runs')
        .select('job_name, status, detail, finished_at')
        .in(
          'job_name',
          JOBS.map((job) => job.name),
        )
        .order('finished_at', { ascending: false })
        .limit(RUNS_PER_JOB * JOBS.length)
        .abortSignal(controller.signal);
    } finally {
      clearTimeout(timer);
    }
    const { data, error } = result;

    if (error || !data) {
      setState({ status: 'error' });
      return;
    }
    const runs: JobRun[] = data.map((row) => ({
      jobName: row.job_name,
      status: row.status === 'ok' ? 'ok' : 'failed',
      detail: row.detail,
      finishedAt: new Date(row.finished_at),
    }));
    const now = new Date();
    setState({ status: 'ready', jobs: JOBS.map((job) => ({ job, health: jobHealth(job, runs, now) })) });
  }, []);

  useEffect(() => {
    let active = true;
    const run = () => {
      load().catch(() => {
        if (active) setState({ status: 'error' });
      });
    };
    run();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') run();
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [load]);

  return state;
}
