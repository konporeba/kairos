// The server's half of Reports (S-26): one read-only call per range, kept in memory until the
// app reloads or the page is pulled to refresh. Online only: offline or on failure it answers
// null, and the page shows what the device works out itself (reports.ts).
import { parseReportSummary, type ReportRange, type ReportSummary } from '@/lib/reports';
import { supabase } from '@/lib/supabase';

const TIMEOUT_MS = 15_000;

const cache = new Map<ReportRange, ReportSummary>();
const inFlight = new Map<ReportRange, Promise<ReportSummary | null>>();

/** The summary for a range, from memory unless `refresh`; null when offline or on failure. */
export function fetchReportSummary(range: ReportRange, { refresh = false }: { refresh?: boolean } = {}): Promise<ReportSummary | null> {
  const cached = cache.get(range);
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

/** The summary already in memory, if any (to draw the page at once). */
export function cachedReportSummary(range: ReportRange): ReportSummary | null {
  return cache.get(range) ?? null;
}
