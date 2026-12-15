import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import {
  JOBS,
  jobCheckProblem,
  jobHealth,
  type JobCheckProblem,
  type JobDefinition,
  type JobHealth,
  type JobRun,
} from '@/lib/job-health';
import { supabase } from '@/lib/supabase';

/** Plenty to find each job's latest run and latest success. */
const RUNS_PER_JOB = 20;
/** A stalled network ends in `error` instead of loading forever. */
const TIMEOUT_MS = 10_000;
/** While the app stays open, reload so a job that becomes overdue shows without reopening. */
const REFRESH_MS = 15 * 60_000;

export type JobHealthState =
  | { status: 'loading' }
  | { status: 'error'; problem: JobCheckProblem }
  | { status: 'ready'; jobs: { job: JobDefinition; health: JobHealth }[] };

type RunRow = { job_name: string; status: string; detail: string | null; finished_at: string };

/**
 * Health of every registered job, from the owner's recent `job_runs`. Refreshes when the app
 * returns to the foreground and every 15 minutes while open. A failed read is `error`, never a
 * job failure; `problem` tells an offline read apart from a server error (a broken check).
 */
export function useJobHealth(): JobHealthState {
  const [state, setState] = useState<JobHealthState>({ status: 'loading' });

  const load = useCallback(async (): Promise<JobHealthState> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      // One query per job, so a frequent job can never push another job's runs out of the limit.
      const results = await Promise.all(
        JOBS.map((job) =>
          supabase
            .from('job_runs')
            .select('job_name, status, detail, finished_at')
            .eq('job_name', job.name)
            .order('finished_at', { ascending: false })
            .limit(RUNS_PER_JOB)
            .abortSignal(controller.signal),
        ),
      );
      const failed = results.filter((result) => result.error || !result.data);
      if (failed.length > 0) {
        const problems = failed.map((result) => jobCheckProblem(result.status));
        return { status: 'error', problem: problems.includes('server') ? 'server' : 'offline' };
      }
      const runs: JobRun[] = results.flatMap((result) =>
        (result.data as RunRow[]).map((row) => ({
          jobName: row.job_name,
          status: row.status === 'ok' ? ('ok' as const) : ('failed' as const),
          detail: row.detail,
          finishedAt: new Date(row.finished_at),
        })),
      );
      const now = new Date();
      return { status: 'ready', jobs: JOBS.map((job) => ({ job, health: jobHealth(job, runs, now) })) };
    } finally {
      clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = () => {
      load()
        .catch((): JobHealthState => ({ status: 'error', problem: 'offline' })) // thrown: no response
        .then((next) => {
          if (active) setState(next);
        });
    };
    run();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') run();
    });
    const timer = setInterval(run, REFRESH_MS);
    return () => {
      active = false;
      sub.remove();
      clearInterval(timer);
    };
  }, [load]);

  return state;
}
