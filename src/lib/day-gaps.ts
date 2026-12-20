// Free time of one day, shared by the day plan (S-05), the week plan (S-09) and the calendar.
// The week plan and the calendar also share the order a future day's tasks are placed in
// (`placeGiven`, week-plan.ts, in the day plan's order), so after approval they agree.
// Minutes since midnight throughout. A task takes one free gap (it is never split).

export type Range = { start: number; end: number };

/** Free ranges of `window` once `busy` is taken out, earliest first. */
export function subtract(window: Range, busy: Range[]): Range[] {
  let free: Range[] = window.end > window.start ? [window] : [];
  for (const b of busy) {
    const next: Range[] = [];
    for (const f of free) {
      if (b.end <= f.start || b.start >= f.end) {
        next.push(f);
        continue;
      }
      if (b.start > f.start) next.push({ start: f.start, end: b.start });
      if (b.end < f.end) next.push({ start: b.end, end: f.end });
    }
    free = next;
  }
  return free.sort((a, b) => a.start - b.start);
}

export const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;

/** Earliest start in `free` (inside `within`, and ending by `endBy` when given) for `minutes`. */
export function firstFit(free: Range[], minutes: number, within?: Range, endBy?: number): number | null {
  for (const f of free) {
    const start = within ? Math.max(f.start, within.start) : f.start;
    const end = within ? Math.min(f.end, within.end) : f.end;
    if (end - start < minutes) continue;
    if (endBy !== undefined && start + minutes > endBy) continue;
    return start;
  }
  return null;
}

export type FitOptions = {
  /** Only inside the best hours. */
  best?: boolean;
  /** Must end by this minute. */
  endBy?: number;
  /** Start no earlier than this minute. */
  from?: number;
};

/** A day's free time as tasks are placed into it. */
export type DayGaps = {
  readonly work: Range;
  readonly best: Range;
  /** Free ranges of the work window, starting no earlier than `from` when given. */
  free(from?: number): Range[];
  /** Earliest start for `minutes`, or null when no gap takes it. */
  fit(minutes: number, options?: FitOptions): number | null;
  /** Mark a range busy (a meeting, a fixed task, a placement). */
  take(range: Range): void;
  /** Whether a range overlaps anything already busy. */
  clashes(range: Range): boolean;
  /** Whether any free time is left inside the best hours. */
  hasBestTime(): boolean;
  /** Free minutes left in the work window. */
  freeMinutes(): number;
};

export function dayGaps(work: Range, best: Range, busy: Range[] = []): DayGaps {
  const taken: Range[] = [...busy];
  const free = (from?: number) => {
    const all = subtract(work, taken);
    return from === undefined
      ? all
      : all.map((r) => ({ start: Math.max(r.start, from), end: r.end })).filter((r) => r.end > r.start);
  };
  return {
    work,
    best,
    free,
    fit: (minutes, options = {}) => firstFit(free(options.from), minutes, options.best ? best : undefined, options.endBy),
    take: (range) => {
      taken.push(range);
    },
    clashes: (range) => taken.some((r) => overlaps(r, range)),
    hasBestTime: () => free().some((r) => Math.min(r.end, best.end) > Math.max(r.start, best.start)),
    freeMinutes: () => free().reduce((sum, r) => sum + (r.end - r.start), 0),
  };
}
