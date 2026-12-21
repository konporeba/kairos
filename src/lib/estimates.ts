// Learned estimates (S-19, FR-026): how long a task will take, from how long similar completed
// tasks really took (the owner's answer, else the timer total). Computed on the device and never
// written onto a task, so a length the owner set always wins; plans use an estimate only for
// tasks without one. "Similar" is, in order: the same repeat series, the shared keyword with the
// most samples, the same list; each needs MIN_SAMPLES.
import type { Task } from '@/lib/tasks';
import { actualMinutes, type TimeEntry } from '@/lib/time-entries';

/** Samples a group needs before it gives an estimate. */
export const MIN_SAMPLES = 3;
/** Only the most recent samples of a group count. */
export const SAMPLE_WINDOW = 20;

export type EstimateBasis =
  | { kind: 'series'; label: string }
  /** `label`: the keyword as the owner wrote it. */
  | { kind: 'keyword'; label: string }
  /** `label`: the list's id (the screen shows its name). */
  | { kind: 'list'; label: string };

export type Estimate = {
  /** Median, rounded to 5 minutes, at least 5. */
  minutes: number;
  /** 25th and 75th percentiles, rounded to 5 minutes. */
  low: number;
  high: number;
  /** Samples used (at most SAMPLE_WINDOW). */
  count: number;
  basis: EstimateBasis;
};

type Sample = { taskId: string; minutes: number; completedAt: string };

export type EstimateIndex = {
  seriesRoot: (task: Pick<Task, 'id' | 'repeatOf'>) => string;
  bySeries: Map<string, Sample[]>;
  /** By keyword in lower case. */
  byKeyword: Map<string, Sample[]>;
  byList: Map<string, Sample[]>;
};

/** Groups completed tasks' actual times; built once per render, linear in tasks and entries. */
export function buildEstimateIndex(tasks: Task[], entries: TimeEntry[]): EstimateIndex {
  const entriesByTask = new Map<string, TimeEntry[]>();
  for (const e of entries) {
    const list = entriesByTask.get(e.taskId);
    if (list) list.push(e);
    else entriesByTask.set(e.taskId, [e]);
  }
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const roots = new Map<string, string>();
  const seriesRoot = (task: Pick<Task, 'id' | 'repeatOf'>): string => {
    const known = roots.get(task.id);
    if (known) return known;
    // Follow repeat_of back to the first copy this device holds (guarding against a loop).
    const seen = new Set<string>([task.id]);
    let root = task.id;
    let prev = task.repeatOf;
    while (prev && !seen.has(prev)) {
      seen.add(prev);
      const cached = roots.get(prev);
      if (cached) {
        root = cached;
        break;
      }
      root = prev;
      prev = taskById.get(prev)?.repeatOf ?? null;
    }
    for (const id of seen) roots.set(id, root);
    return root;
  };

  const bySeries = new Map<string, Sample[]>();
  const byKeyword = new Map<string, Sample[]>();
  const byList = new Map<string, Sample[]>();
  const add = (map: Map<string, Sample[]>, key: string, sample: Sample) => {
    const list = map.get(key);
    if (list) list.push(sample);
    else map.set(key, [sample]);
  };
  for (const task of tasks) {
    if (!task.completedAt || task.deletedAt) continue;
    const own = entriesByTask.get(task.id);
    const minutes = own ? actualMinutes(task.id, own) : null;
    if (!minutes || minutes <= 0) continue;
    const sample = { taskId: task.id, minutes, completedAt: task.completedAt };
    add(bySeries, seriesRoot(task), sample);
    for (const k of new Set((task.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean))) add(byKeyword, k, sample);
    if (task.listId) add(byList, task.listId, sample);
  }
  // Newest first, so the window keeps the most recent.
  const newestFirst = (a: Sample, b: Sample) => Date.parse(b.completedAt) - Date.parse(a.completedAt);
  for (const map of [bySeries, byKeyword, byList]) for (const list of map.values()) list.sort(newestFirst);
  return { seriesRoot, bySeries, byKeyword, byList };
}

const round5 = (n: number) => Math.round(n / 5) * 5;

/** The q-th quantile (0–1) of sorted values, interpolated. */
function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** The group's recent samples other than the task itself, or null when there are too few. */
function recent(samples: Sample[] | undefined, taskId: string): number[] | null {
  if (!samples) return null;
  const picked: number[] = [];
  for (const s of samples) {
    if (s.taskId === taskId) continue;
    picked.push(s.minutes);
    if (picked.length === SAMPLE_WINDOW) break;
  }
  return picked.length >= MIN_SAMPLES ? picked : null;
}

function summarise(values: number[], basis: EstimateBasis): Estimate {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    minutes: Math.max(5, round5(quantile(sorted, 0.5))),
    low: Math.max(5, round5(quantile(sorted, 0.25))),
    high: Math.max(5, round5(quantile(sorted, 0.75))),
    count: sorted.length,
    basis,
  };
}

/** How long `task` will likely take, from similar completed tasks; null without enough history. */
export function estimateFor(task: Pick<Task, 'id' | 'repeatOf' | 'keywords' | 'listId'>, index: EstimateIndex): Estimate | null {
  const series = recent(index.bySeries.get(index.seriesRoot(task)), task.id);
  if (series) return summarise(series, { kind: 'series', label: 'this series' });

  let best: { values: number[]; label: string } | null = null;
  const seen = new Set<string>();
  for (const raw of task.keywords ?? []) {
    const key = raw.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const values = recent(index.byKeyword.get(key), task.id);
    // Most samples wins; on a tie, the keyword listed first.
    if (values && (!best || values.length > best.values.length)) best = { values, label: raw.trim() };
  }
  if (best) return summarise(best.values, { kind: 'keyword', label: best.label });

  const list = task.listId ? recent(index.byList.get(task.listId), task.id) : null;
  if (list && task.listId) return summarise(list, { kind: 'list', label: task.listId });
  return null;
}

/** A per-task lookup over one index, remembering each answer (for the planners). */
export function estimateLookup(index: EstimateIndex): (task: Task) => Estimate | null {
  const cache = new Map<string, Estimate | null>();
  return (task) => {
    if (!cache.has(task.id)) cache.set(task.id, estimateFor(task, index));
    return cache.get(task.id) ?? null;
  };
}

/**
 * The "Similar tasks took ~60m · Use 60" hint: shown when the owner's length differs from the
 * estimate by at least 15 minutes and at least 25% (of the estimate).
 */
export function differsFromEstimate(ownMinutes: number | null, estimate: Estimate | null): boolean {
  if (!ownMinutes || ownMinutes <= 0 || !estimate) return false;
  const diff = Math.abs(ownMinutes - estimate.minutes);
  return diff >= 15 && diff >= estimate.minutes * 0.25;
}
