// The server's half of Reports (S-26): one read-only call per range, kept in memory for the day
// it was made on (until the app reloads, the page is refreshed, or the day changes). Online only: offline or on failure it answers
// null, and the page shows what the device works out itself (reports.ts).
import { type ReportTakeaway, takeawayFromRow, type TakeawaySection } from '@/lib/report-takeaways';
import { parseReportSummary, type ReportRange, type ReportSummary } from '@/lib/reports';
import { supabase } from '@/lib/supabase';
import type { ServerRow } from '@/lib/sync-model';

const TIMEOUT_MS = 15_000;
/** The function gives Claude 20 seconds. */
const TAKEAWAY_TIMEOUT_MS = 30_000;

const cache = new Map<ReportRange, ReportSummary>();
const inFlight = new Map<ReportRange, Promise<ReportSummary | null>>();

/**
 * The summary for a range, from memory unless `refresh` or it was made on another day than
 * `today` (its periods would be off by one); null when offline or on failure.
 */
export function fetchReportSummary(
  range: ReportRange,
  { refresh = false, today }: { refresh?: boolean; today?: string } = {},
): Promise<ReportSummary | null> {
  const cached = cachedReportSummary(range, today);
  if (cached && !refresh) return Promise.resolve(cached);
  const running = inFlight.get(range);
  if (running) return running;
  const request = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const { data, error } = await supabase.rpc('report_summary', { p_range: range }).abortSignal(controller.signal);
      const summary = error ? null : parseReportSummary(data);
      if (summary) cache.set(range, summary);
      return summary;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlight.delete(range);
    }
  })();
  inFlight.set(range, request);
  return request;
}

/** The summary already in memory, if any and (given `today`) made today (to draw the page at once). */
export function cachedReportSummary(range: ReportRange, today?: string): ReportSummary | null {
  const cached = cache.get(range) ?? null;
  return cached && (today === undefined || cached.today === today) ? cached : null;
}

/**
 * Asks report-takeaways for one line per section (S-26 phase 4). Resolves with the stored lines
 * (they also arrive through sync), or null when offline or when writing failed: the page then
 * keeps any older line, marked with its date.
 */
export async function writeReportTakeaways(
  range: ReportRange,
  sections: { section: TakeawaySection; inputs: unknown }[],
): Promise<ReportTakeaway[] | null> {
  try {
    const { data, error } = await supabase.functions.invoke<{ takeaways?: ServerRow[] }>('report-takeaways', {
      body: { range, sections },
      timeout: TAKEAWAY_TIMEOUT_MS,
    });
    if (error || !Array.isArray(data?.takeaways)) return null;
    return data.takeaways.map(takeawayFromRow);
  } catch {
    return null;
  }
}
