import { useCallback, useEffect, useState } from 'react';

import { researchRuns, type ResearchRun } from '@/lib/ai-api';
import { stallsAt } from '@/lib/research';

/** How often a task screen asks for news while a run is being researched. */
const POLL_MS = 4_000;

export type TaskResearchState = {
  /** The task's runs, newest first; null until first read. */
  runs: ResearchRun[] | null;
  /** True when the last read failed (offline, server down). */
  unreadable: boolean;
  reload: () => Promise<void>;
};

/**
 * A task's research runs (S-28), read from the server while the task screen is open; refetched
 * every few seconds while a run is active (until it has stalled), so results appear without
 * leaving the screen. Not
 * synced to the device: research needs a connection.
 */
export function useResearch(taskId: string): TaskResearchState {
  // Kept with the task they belong to, so another task's runs never show while its own load.
  const [read, setRead] = useState<{ taskId: string; runs: ResearchRun[] | null; unreadable: boolean } | null>(null);
  const mine = read?.taskId === taskId ? read : null;
  const runs = mine?.runs ?? null;
  const unreadable = mine?.unreadable ?? false;

  const reload = useCallback(async () => {
    const fresh = await researchRuns(taskId);
    setRead((prev) => ({
      taskId,
      // A failed read keeps what was shown for this task.
      runs: fresh ?? (prev?.taskId === taskId ? prev.runs : null),
      unreadable: fresh === null,
    }));
  }, [taskId]);

  useEffect(() => {
    let live = true;
    void researchRuns(taskId).then((fresh) => {
      if (live) setRead({ taskId, runs: fresh, unreadable: fresh === null });
    });
    return () => {
      live = false;
    };
  }, [taskId]);

  // Polls only while the newest run is active, and stops once it has stalled (review F4).
  const stallAt = stallsAt(runs?.[0]);
  useEffect(() => {
    if (stallAt === null) return;
    const left = stallAt - Date.now();
    if (left <= 0) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    const stop = setTimeout(() => clearInterval(timer), left);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [stallAt, reload]);

  return { runs, unreadable, reload };
}
