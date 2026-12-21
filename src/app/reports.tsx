import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { type BarColumn, ReportBars } from '@/components/report-bars';
import { NeedsConnection, ReportSection } from '@/components/report-section';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { cachedReportSummary, fetchReportSummary } from '@/lib/report-api';
import {
  type BreakdownRow,
  columnLabel,
  completionLine,
  defaultPeriod,
  estimateAccuracy,
  estimatesLine,
  estimatesNote,
  periodLabel,
  periodNoun,
  plannedLine,
  plannedVsDone,
  postponesLine,
  promisesLine,
  type ReportRange,
  reportPeriods,
  type ReportSummary,
  sourceSplit,
  type SummaryPeriod,
  topRows,
} from '@/lib/reports';
import { localDay } from '@/lib/tasks';

/** The range last chosen, for the rest of the session. */
let lastRange: ReportRange = 'week';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

type Load = 'loading' | 'ok' | 'failed';

/**
 * The server's summary for a range: from memory at once, then fetched. A failed fetch keeps the
 * numbers already shown; Retry and refresh fetch again.
 */
function useSummary(range: ReportRange) {
  const [state, setState] = useState<{ range: ReportRange; summary: ReportSummary | null; load: Load } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchReportSummary(range).then((next) => {
      if (live) setState({ range, summary: next ?? cachedReportSummary(range), load: next ? 'ok' : 'failed' });
    });
    return () => {
      live = false;
    };
  }, [range]);
  const cached = cachedReportSummary(range);
  const current = state?.range === range ? state : { summary: cached, load: (cached ? 'ok' : 'loading') as Load };
  const refresh = useCallback(async () => {
    setRefreshing(true);
    const next = await fetchReportSummary(range, { refresh: true });
    setState({ range, summary: next ?? cachedReportSummary(range), load: next ? 'ok' : 'failed' });
    setRefreshing(false);
  }, [range]);
  return { summary: current.summary, load: refreshing ? ('loading' as Load) : current.load, refresh };
}

/** Lists or projects of the chosen period: the top 5, then "Other (N)", which expands. */
function Breakdown({ title, rows, empty }: { title: string; rows: BreakdownRow[]; empty: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const { shown, rest, other } = topRows(rows);
  const line = (key: string, name: string, done: number, postponed: number, muted = false) => (
    <View key={key} style={styles.tableRow} accessible accessibilityLabel={`${name}: ${done} done, ${postponed} postponed`}>
      <ThemedText type="small" style={styles.grow} numberOfLines={1} themeColor={muted ? 'textSecondary' : 'text'}>
        {name}
      </ThemedText>
      <ThemedText type="small" style={styles.num}>
        {done}
      </ThemedText>
      <ThemedText type="small" style={styles.num}>
        {postponed}
      </ThemedText>
    </View>
  );
  return (
    <View style={styles.table}>
      <View style={styles.tableRow}>
        <ThemedText type="smallBold" style={styles.grow}>
          {title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.num}>
          Done
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.num}>
          Moved
        </ThemedText>
      </View>
      {rows.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {empty}
        </ThemedText>
      ) : null}
      {shown.map((r) => line(r.id ?? 'inbox', r.name, r.completed, r.postponed))}
      {other.count > 0 && !open ? (
        <Pressable role="button" aria-expanded={false} onPress={() => setOpen(true)} style={styles.tableRow}>
          <ThemedText type="small" style={[styles.grow, { color: theme.accent }]}>
            Other ({other.count})
          </ThemedText>
          <ThemedText type="small" style={styles.num}>
            {other.completed}
          </ThemedText>
          <ThemedText type="small" style={styles.num}>
            {other.postponed}
          </ThemedText>
        </Pressable>
      ) : null}
      {open ? rest.map((r) => line(r.id ?? 'inbox', r.name, r.completed, r.postponed, true)) : null}
    </View>
  );
}

/**
 * Reports (S-26, FR-032): how the last weeks or months went, by section. Completion, postpones,
 * shared dates and the breakdowns come from the server (they need tasks the device no longer
 * holds); planned vs done and estimate accuracy are worked out on the device, so they also show
 * offline. Tapping a period chooses the one the summaries and breakdowns describe.
 */
export default function ReportsScreen() {
  const theme = useTheme();
  const now = useNow();
  const today = localDay(now);
  const { planDays, taskHistory, timeEntries, loaded } = useTasks();
  const [range, setRangeState] = useState<ReportRange>(lastRange);
  const periods = useMemo(() => reportPeriods(range, today), [range, today]);
  const [selected, setSelected] = useState(() => defaultPeriod(periods));
  const { summary, load, refresh } = useSummary(range);
  const [pulling, setPulling] = useState(false);

  const setRange = (next: ReportRange) => {
    lastRange = next;
    setRangeState(next);
    setSelected(defaultPeriod(reportPeriods(next, today)));
  };

  // The server counts in the owner's zone; periods are matched by their first day.
  const server = useMemo(() => {
    const byStart = new Map((summary?.range === range ? summary.periods : []).map((p) => [p.start, p]));
    return summary && summary.range === range ? periods.map((p) => byStart.get(p.start) ?? null) : null;
  }, [summary, range, periods]);
  const planned = useMemo(() => plannedVsDone(periods, planDays, today), [periods, planDays, today]);
  const accuracy = useMemo(() => estimateAccuracy(periods, taskHistory, timeEntries), [periods, taskHistory, timeEntries]);
  const taskIds = useMemo(() => new Set(taskHistory.filter((t) => !t.deletedAt).map((t) => t.id)), [taskHistory]);

  const at = Math.min(selected, periods.length - 1);
  const chosen = periods[at];
  const noun = periodNoun(range);
  const name = (i: number) => periodLabel(range, periods[i]);
  const columns = (value: (i: number) => number | null, text: (v: number | null) => string, what: (v: number | null) => string): BarColumn[] =>
    periods.map((p, i) => {
      const v = value(i);
      return { label: columnLabel(range, p), value: v, text: text(v), current: p.current, accessibilityLabel: `${name(i)}: ${what(v)}` };
    });
  const bars = (cols: BarColumn[]) => <ReportBars columns={cols} selected={at} onSelect={setSelected} />;
  const serverAt: SummaryPeriod | null = server?.[at] ?? null;
  const serverMissing = !server ? <NeedsConnection loading={load === 'loading'} onRetry={() => void refresh()} /> : null;

  async function pull() {
    setPulling(true);
    await refresh();
    setPulling(false);
  }

  const completedTotal = server?.reduce((sum, p) => sum + (p?.completed ?? 0), 0) ?? 0;
  const postponedTotal = server?.reduce((sum, p) => sum + (p?.postpones.count ?? 0), 0) ?? 0;
  const closedDays = planned.reduce((sum, p) => sum + p.hit + p.missed + p.rest + p.freeze + p.off + p.unplanned, 0);
  const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

  return (
    <TaskScreen
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pull()} />}
      header={
        <View style={styles.header}>
          <Pressable role="link" onPress={goBack}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              ‹ Lists
            </ThemedText>
          </Pressable>
          <ThemedText type="subtitle">Reports</ThemedText>
          <View style={styles.switchRow}>
            <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Period">
              <Choice label="Weeks" selected={range === 'week'} onPress={() => setRange('week')} />
              <Choice label="Months" selected={range === 'month'} onPress={() => setRange('month')} />
            </View>
            <Pressable role="button" onPress={() => void refresh()} hitSlop={6} disabled={load === 'loading'}>
              <ThemedText type="small" style={{ color: load === 'loading' ? theme.textSecondary : theme.accent }}>
                {load === 'loading' ? 'Refreshing…' : 'Refresh'}
              </ThemedText>
            </Pressable>
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {name(at)}
            {chosen.current ? ' (so far)' : ''} · tap a column to choose another {noun}
          </ThemedText>
        </View>
      }>
      <View style={styles.sections}>
        <ReportSection
          title="Completion"
          summary={server ? completionLine(range, server.map((p) => p?.completed ?? 0), at, chosen.current) : null}
          note={server && completedTotal === 0 ? 'Nothing completed yet' : null}>
          {server
            ? bars(columns((i) => server[i]?.completed ?? 0, (v) => String(v ?? 0), (v) => `${v ?? 0} completed`))
            : serverMissing}
        </ReportSection>

        <ReportSection
          title="Planned vs done"
          summary={closedDays > 0 ? plannedLine(planned[at]) : null}
          note={loaded && planDays.length === 0 ? 'No closed days yet: each day is closed just after midnight.' : null}>
          {closedDays > 0
            ? bars(
                columns(
                  (i) => planned[i].share,
                  pct,
                  (v) => (v === null ? 'no approved plan' : `${pct(v)} of planned done`),
                ),
              )
            : null}
        </ReportSection>

        <ReportSection
          title="Postpones"
          summary={serverAt ? postponesLine(serverAt.postpones) : null}
          note={server && postponedTotal === 0 ? 'No postpones yet' : null}>
          {server ? (
            <>
              {bars(
                columns(
                  (i) => server[i]?.postpones.count ?? 0,
                  (v) => String(v ?? 0),
                  (v) => `${v ?? 0} postponed`,
                ),
              )}
              {serverAt && serverAt.postpones.top.length > 0 ? (
                <View style={styles.top}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Most postponed this {noun}
                  </ThemedText>
                  {serverAt.postpones.top.map((t) => {
                    const label = `${t.title} · ${t.count}× · ${t.days} ${t.days === 1 ? 'day' : 'days'}`;
                    return taskIds.has(t.taskId) ? (
                      <Pressable key={t.taskId} role="link" onPress={() => router.push(`/task/${t.taskId}`)}>
                        <ThemedText type="small" style={{ color: theme.accent }} numberOfLines={1}>
                          {label}
                        </ThemedText>
                      </Pressable>
                    ) : (
                      <ThemedText key={t.taskId} type="small" numberOfLines={1}>
                        {label}
                      </ThemedText>
                    );
                  })}
                </View>
              ) : null}
            </>
          ) : (
            serverMissing
          )}
        </ReportSection>

        <ReportSection
          title="Estimates"
          summary={accuracy.total.enough ? estimatesLine(accuracy.periods[at], range) : null}
          note={estimatesNote(accuracy.total)}>
          {accuracy.total.enough ? (
            <>
              {bars(
                columns(
                  (i) => (accuracy.periods[i].samples > 0 ? accuracy.periods[i].within / accuracy.periods[i].samples : null),
                  pct,
                  (v) => (v === null ? 'no timed tasks' : `${pct(v)} within 25% of the estimate`),
                ),
              )}
              <ThemedText type="small" themeColor="textSecondary">
                {sourceSplit(accuracy.total.bySource)}
              </ThemedText>
            </>
          ) : null}
          {serverAt ? <ThemedText type="small">{promisesLine(serverAt.promises)}</ThemedText> : serverMissing}
        </ReportSection>

        <ReportSection title="By list and project" summary={serverAt ? `${name(at)}${chosen.current ? ' so far' : ''}` : null}>
          {serverAt ? (
            <>
              <Breakdown key={`l-${range}-${at}`} title="Lists" rows={serverAt.lists} empty={`Nothing done or postponed this ${noun}`} />
              <Breakdown key={`p-${range}-${at}`} title="Projects" rows={serverAt.projects} empty={`No project work this ${noun}`} />
            </>
          ) : (
            serverMissing
          )}
        </ReportSection>
      </View>
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  sections: {
    gap: Spacing.three,
    paddingBottom: Spacing.four,
  },
  top: {
    gap: Spacing.one,
  },
  table: {
    gap: Spacing.one,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  grow: {
    flex: 1,
  },
  num: {
    width: 48,
    textAlign: 'right',
  },
});
