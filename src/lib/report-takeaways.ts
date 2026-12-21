// AI takeaways on Reports (S-26 phase 4): one stored line per range and section, written by the
// report-takeaways function when the owner taps, synced read-only like plan_days. Each line keeps
// the figures it was written from; when the page's figures differ now, the line is out of date.
// Pure: the inputs the page sends, the staleness check and the lookup.
import {
  type AccuracyReport,
  columnLabel,
  periodLabel,
  type PlannedDone,
  type ReportPeriod,
  type ReportRange,
  type SummaryPeriod,
  topRows,
} from '@/lib/reports';
import type { EntityDef, ServerRow } from '@/lib/sync-model';

export type TakeawaySection = 'completion' | 'planned' | 'postpones' | 'estimates' | 'breakdown';
export const TAKEAWAY_SECTIONS: readonly TakeawaySection[] = ['completion', 'planned', 'postpones', 'estimates', 'breakdown'];

/** Sections whose figures come from the server (unknown offline). */
export const SERVER_SECTIONS: ReadonlySet<TakeawaySection> = new Set(['completion', 'postpones', 'estimates', 'breakdown']);

export type ReportTakeaway = {
  id: string;
  range: ReportRange;
  section: TakeawaySection;
  text: string;
  /** The figures it was written from, as sent. */
  inputs: unknown;
  model: string;
  /** ISO. */
  writtenAt: string;
  fieldEditedAt: Record<string, string>;
  fieldSource: Record<string, never>;
};

const isSection = (v: unknown): v is TakeawaySection => TAKEAWAY_SECTIONS.includes(v as TakeawaySection);

export function takeawayFromRow(row: ServerRow): ReportTakeaway {
  return {
    id: row.id as string,
    range: row.range === 'month' ? 'month' : 'week',
    section: isSection(row.section) ? row.section : 'completion',
    text: typeof row.text === 'string' ? row.text : '',
    inputs: row.inputs ?? null,
    model: typeof row.model === 'string' ? row.model : '',
    writtenAt: row.written_at as string,
    fieldEditedAt: {},
    fieldSource: {},
  };
}

export const reportTakeawayEntity: EntityDef<ReportTakeaway> = {
  name: 'report_takeaway',
  table: 'report_takeaways',
  columns: 'id, range, section, text, inputs, model, written_at, updated_at',
  fromRow: takeawayFromRow,
  // Only the report-takeaways function writes them.
  fieldToKey: {},
  create: () => null,
  normalise: (row) => row,
  // At most ten small rows: keep them all, so they show offline.
  keep: () => true,
  fullFetchFilters: () => [],
};

/** JSON with object keys sorted, so key order never makes figures look changed. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Whether a stored line was written from other figures than the page shows now. */
export function isStale(stored: Pick<ReportTakeaway, 'inputs'>, current: unknown): boolean {
  return canonicalJson(stored.inputs) !== canonicalJson(current);
}

/** The stored line for a range and section: the newest, when sync and a reply both hold one. */
export function takeawayFor(takeaways: readonly ReportTakeaway[], range: ReportRange, section: TakeawaySection): ReportTakeaway | null {
  let found: ReportTakeaway | null = null;
  for (const t of takeaways) {
    if (t.range !== range || t.section !== section) continue;
    if (!found || Date.parse(t.writtenAt) > Date.parse(found.writtenAt)) found = t;
  }
  return found;
}

export type TakeawayView = {
  range: ReportRange;
  periods: readonly ReportPeriod[];
  /** The chosen period. */
  at: number;
  /** The server's figures per period, or null offline. */
  server: readonly (SummaryPeriod | null)[] | null;
  planned: readonly PlannedDone[];
  accuracy: AccuracyReport;
};

const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

/**
 * Each section's figures as the page shows them, for the AI and for the staleness check: the
 * periods with their numbers, the chosen one, and names (lists, projects, top tasks). Sections
 * with no data are left out (so are server sections offline).
 */
export function takeawayInputs(view: TakeawayView): Partial<Record<TakeawaySection, unknown>> {
  const { range, periods, at, server, planned, accuracy } = view;
  const label = (i: number) => `${columnLabel(range, periods[i])}${periods[i].current ? ' (so far)' : ''}`;
  const base = { range, chosen: `${periodLabel(range, periods[at])}${periods[at].current ? ' (so far)' : ''}` };
  const out: Partial<Record<TakeawaySection, unknown>> = {};

  const closed = planned.some((p) => p.hit + p.missed + p.rest + p.freeze + p.off + p.unplanned > 0);
  if (closed) {
    out.planned = {
      ...base,
      periods: planned.map((p, i) => ({
        period: label(i),
        planned: p.planned,
        done: p.done,
        sharePercent: p.share === null ? null : Math.round(p.share * 100),
        hitDays: p.hit,
        missedDays: p.missed,
        restDays: p.rest,
        freezeDays: p.freeze,
        daysOff: p.off,
        daysWithoutPlan: p.unplanned,
      })),
    };
  }

  if (!server) return out;
  const chosen = server[at];

  if (server.some((p) => (p?.completed ?? 0) > 0)) {
    out.completion = { ...base, periods: server.map((p, i) => ({ period: label(i), completed: p?.completed ?? 0 })) };
  }

  if (server.some((p) => (p?.postpones.count ?? 0) > 0)) {
    out.postpones = {
      ...base,
      periods: server.map((p, i) => ({
        period: label(i),
        postpones: p?.postpones.count ?? 0,
        daysSlipped: p?.postpones.days ?? 0,
        automatic: p?.postpones.auto ?? 0,
      })),
      mostPostponedInChosen: (chosen?.postpones.top ?? []).map((t) => ({ task: t.title, postpones: t.count, daysSlipped: t.days })),
    };
  }

  const promised = server.some((p) => (p?.promises.due ?? 0) > 0);
  if (accuracy.total.enough || promised) {
    out.estimates = {
      ...base,
      ...(accuracy.total.enough
        ? {
            periods: accuracy.periods.map((a, i) => ({ period: label(i), timedTasks: a.samples, within25Percent: a.within, medianActualOverEstimate: round2(a.ratio) })),
            bySource: accuracy.total.bySource,
            medianActualOverEstimate: round2(accuracy.total.ratio),
          }
        : {}),
      sharedDates: server.map((p, i) => ({ period: label(i), due: p?.promises.due ?? 0, kept: p?.promises.kept ?? 0 })),
    };
  }

  if (chosen && (chosen.lists.length > 0 || chosen.projects.length > 0)) {
    const table = (rows: SummaryPeriod['lists']) => {
      const { shown, other } = topRows(rows);
      return {
        top: shown.map((r) => ({ name: r.name, done: r.completed, postponed: r.postponed })),
        ...(other.count > 0 ? { other } : {}),
      };
    };
    out.breakdown = { ...base, lists: table(chosen.lists), projects: table(chosen.projects) };
  }
  return out;
}
