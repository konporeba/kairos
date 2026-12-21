// The weekly review's online parts (S-27): a week's live figures from the weekly_review RPC, kept
// in memory for the day they were read on, every win of a week (weekly_review_wins, for "and N
// more"), and the owner's Retry of a summary's AI text.
// Offline or on failure both answer null/false: the review then shows the stored summary.
import { supabase } from '@/lib/supabase';
import { parseWeekFigures, parseWins, type WeekFigures, type WinFigure } from '@/lib/weekly-reviews';

const TIMEOUT_MS = 15_000;
/** The function gives Claude 20 seconds. */
const RETRY_TIMEOUT_MS = 30_000;

const cache = new Map<string, { day: string; figures: WeekFigures }>();
const inFlight = new Map<string, Promise<WeekFigures | null>>();

/**
 * A week's figures now, from memory when read on `today` already (unless `refresh`); null when
 * offline or on failure.
 */
export function fetchWeekReview(weekStart: string, { today, refresh = false }: { today: string; refresh?: boolean }): Promise<WeekFigures | null> {
  const cached = cachedWeekReview(weekStart, today);
  if (cached && !refresh) return Promise.resolve(cached);
  const running = inFlight.get(weekStart);
  if (running) return running;
  const request = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const { data, error } = await supabase.rpc('weekly_review', { p_week_start: weekStart }).abortSignal(controller.signal);
      const figures = error ? null : parseWeekFigures(data);
      if (figures) cache.set(weekStart, { day: today, figures });
      return figures;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlight.delete(weekStart);
    }
  })();
  inFlight.set(weekStart, request);
  return request;
}

/** The figures already in memory for a week, if read on `today`. */
export function cachedWeekReview(weekStart: string, today: string): WeekFigures | null {
  const hit = cache.get(weekStart);
  return hit && hit.day === today ? hit.figures : null;
}

/** Every win of a week, in the summary's order; null when offline or on failure. */
export async function fetchWeekWins(weekStart: string): Promise<WinFigure[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { data, error } = await supabase.rpc('weekly_review_wins', { p_week_start: weekStart }).abortSignal(controller.signal);
    return error || !Array.isArray(data) ? null : parseWins(data);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks weekly-summary to write a week's text again. True when it was written (the row also
 * arrives through sync); false when offline or when writing failed (the job keeps trying while
 * it is pending).
 */
export async function retryWeekSummary(weekStart: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke<{ status?: string }>('weekly-summary', {
      body: { week_start: weekStart },
      timeout: RETRY_TIMEOUT_MS,
    });
    return !error && data?.status === 'ok';
  } catch {
    return false;
  }
}
