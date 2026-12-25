import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { openTask } from '@/components/open-task';
import { type BarColumn, ReportBars } from '@/components/report-bars';
import { NeedsConnection, ReportSection } from '@/components/report-section';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { TwoColumns } from '@/components/two-columns';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Button, IconButton } from '@/components/button';
import { Icon } from '@/components/icon';
import { Segmented } from '@/components/segmented';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { cachedReportSummary, fetchReportSummary, writeReportTakeaways } from '@/lib/report-api';
import { isStale, type ReportTakeaway, TAKEAWAY_SECTIONS, takeawayFor, takeawayInputs, type TakeawaySection } from '@/lib/report-takeaways';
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
import { reviewedCount, reviewedLine } from '@/lib/weekly-review';

/** The range last chosen, for the rest of the session. */
let lastRange: ReportRange = 'week';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

type Load = 'loading' | 'ok' | 'failed';

/**
 * The server's summary for a range: from memory at once when it was made today, then fetched (and
 * again when the day changes, so the periods move on). A failed fetch keeps today's numbers
 * already shown; Retry and refresh fetch again.
 */
function useSummary(range: ReportRange, today: string) {
  const [state, setState] = useState<{ range: ReportRange; today: string; summary: ReportSummary | null; load: Load } | null>(null);
  // The range and day a refresh is running for: another range never shows "Refreshing…".
  const [refreshing, setRefreshing] = useState<string | null>(null);
  // What is shown now: a refresh that resolves after a switch must not overwrite it.
  const shown = useRef(`${range}:${today}`);
  useEffect(() => {
    shown.current = `${range}:${today}`;
    let live = true;
    void fetchReportSummary(range, { today }).then((next) => {
      if (live) setState({ range, today, summary: next ?? cachedReportSummary(range, today), load: next ? 'ok' : 'failed' });
    });
    return () => {
      live = false;
    };
  }, [range, today]);
  const cached = cachedReportSummary(range, today);
  const current = state?.range === range && state.today === today ? state : { summary: cached, load: (cached ? 'ok' : 'loading') as Load };
  const key = `${range}:${today}`;
  const refresh = useCallback(async () => {
    setRefreshing(key);
    const next = await fetchReportSummary(range, { refresh: true, today });
    // Switched away meanwhile: the reply is in the cache for when this range is shown again.
    if (shown.current === key) setState({ range, today, summary: next ?? cachedReportSummary(range, today), load: next ? 'ok' : 'failed' });
    setRefreshing((r) => (r === key ? null : r));
  }, [key, range, today]);
  return { summary: current.summary, load: refreshing === key ? ('loading' as Load) : current.load, refresh };
}

/**
 * A section's AI line: the stored one, marked when its figures have changed since ("Update") or
 * when the last write failed ("from Mon 5 Jan"); "Takeaway unavailable · Retry" without one.
 */
function Takeaway({
  stored,
  current,
  writing,
  failed,
  onWrite,
}: {
  stored: ReportTakeaway | null;
  /** The section's figures now; undefined when not known (offline) or empty. */
  current: unknown;
  writing: boolean;
  failed: boolean;
  onWrite: () => void;
}) {
  const theme = useTheme();
  const action = (text: string, label: string) => (
    <View style={styles.takeawayRow}>
      <ThemedText type="small" themeColor="textSecondary">
        {text}
      </ThemedText>
      <Button label={label} size="sm" variant="ghost" onPress={onWrite} />
    </View>
  );
  if (writing) {
    return (
      <ThemedText type="small" themeColor="textSecondary" role="status">
        Writing takeaway…
      </ThemedText>
    );
  }
  if (!stored) return failed ? action('Takeaway unavailable ·', 'Retry') : null;
  const stale = current !== undefined && isStale(stored, current);
  return (
    <View style={[styles.takeaway, { backgroundColor: theme.accentSoft }]} accessibilityLabel={`AI takeaway: ${stored.text}`}>
      <View style={styles.takeawayHead}>
        <Icon name="sparkles" size={13} color="accent" />
        <ThemedText type="kicker" themeColor="accent">
          Takeaway
        </ThemedText>
      </View>
      <ThemedText type="small">{stored.text}</ThemedText>
      {failed ? (
        <ThemedText type="small" themeColor="textSecondary">
          AI · from {dayLabel(localDay(new Date(stored.writtenAt)))}
        </ThemedText>
      ) : stale ? (
        action('Numbers changed since ·', 'Update')
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          AI
        </ThemedText>
      )}
    </View>
  );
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
  const { planDays, taskHistory, timeEntries, loaded, reportTakeaways, sync, weeklyReviews } = useTasks();
  const reviewsLine = reviewedLine(reviewedCount(weeklyReviews));
  const [range, setRangeState] = useState<ReportRange>(lastRange);
  const { summary, load, refresh } = useSummary(range, today);
  // Periods follow the server's day when it is known: it counts in the owner's zone, which can
  // differ from this device's (travel), and its periods are matched by their first day.
  const periodDay = summary?.range === range ? summary.today : today;
  const periods = useMemo(() => reportPeriods(range, periodDay), [range, periodDay]);
  const [selected, setSelected] = useState(() => defaultPeriod(periods));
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
  const bars = (cols: BarColumn[], tone: 'accent' | 'warning' | 'q2' = 'accent') => <ReportBars columns={cols} selected={at} onSelect={setSelected} tone={tone} />;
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

  // AI takeaways: the figures each section shows, written on tap; lines come back in the reply
  // (shown at once) and through sync (every device, offline).
  const inputs = useMemo(() => takeawayInputs({ range, periods, at, server, planned, accuracy }), [range, periods, at, server, planned, accuracy]);
  const [replies, setReplies] = useState<ReportTakeaway[]>([]);
  const [writing, setWriting] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const keyOf = (section: TakeawaySection) => `${range}:${section}`;
  const stored = (section: TakeawaySection) => takeawayFor([...reportTakeaways, ...replies], range, section);
  const withData = TAKEAWAY_SECTIONS.filter((section) => inputs[section] !== undefined);
  const anyStored = TAKEAWAY_SECTIONS.some((section) => stored(section) !== null);
  const anyWriting = TAKEAWAY_SECTIONS.some((section) => writing.has(keyOf(section)));

  async function write(sections: readonly TakeawaySection[]) {
    const sent = sections.filter((section) => inputs[section] !== undefined);
    if (sent.length === 0) return;
    const keys = sent.map(keyOf);
    const update = (set: Set<string>, add: boolean) => {
      const next = new Set(set);
      for (const k of keys) {
        if (add) next.add(k);
        else next.delete(k);
      }
      return next;
    };
    setWriting((w) => update(w, true));
    setFailed((f) => update(f, false));
    const rows = await writeReportTakeaways(
      range,
      sent.map((section) => ({ section, inputs: inputs[section] })),
    );
    if (rows) {
      setReplies((r) => [...r, ...rows]);
      void sync();
      // A section the AI wrote nothing for counts as failed.
      const written = new Set(rows.map((r) => keyOf(r.section)));
      setFailed((f) => new Set([...f, ...keys.filter((k) => !written.has(k))]));
    } else {
      setFailed((f) => update(f, true));
    }
    setWriting((w) => update(w, false));
  }

  const takeaway = (section: TakeawaySection) => (
    <Takeaway stored={stored(section)} current={inputs[section]} writing={writing.has(keyOf(section))} failed={failed.has(keyOf(section))} onWrite={() => void write([section])} />
  );

  return (
    <TaskScreen
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pull()} />}
      header={
        <View style={styles.header}>
          <BackButton label="Back" onPress={goBack} rail />
          <ScreenTitle kicker="Reports" title="Your progress, in numbers." marked="in numbers." />
          <View style={styles.switchRow}>
            <Segmented
              size="sm"
              fit
              accessibilityLabel="Period"
              segments={[
                { value: 'week', label: 'Weeks' },
                { value: 'month', label: 'Months' },
              ]}
              value={range}
              onChange={setRange}
            />
            <IconButton
              icon={load === 'loading' ? 'clock' : 'redo'}
              size="sm"
              variant="outline"
              accessibilityLabel={load === 'loading' ? 'Refreshing' : 'Refresh'}
              disabled={load === 'loading'}
              onPress={() => void refresh()}
            />
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {name(at)}
            {chosen.current ? ' (so far)' : ''} · tap a column to choose another {noun}
          </ThemedText>
          {reviewsLine ? (
            <View style={styles.reviewRow}>
              <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
                {reviewsLine}
              </ThemedText>
              <Button label="Weekly review" iconRight="chevronRight" size="sm" variant="ghost" role="link" accessibilityHint="Opens the weekly review" onPress={() => router.push('/weekly-review')} />
            </View>
          ) : null}
          <Button
            label={anyWriting ? 'Writing takeaways…' : anyStored ? 'Update takeaways' : 'Write takeaways'}
            icon="sparkles"
            variant="soft"
            busy={anyWriting}
            disabled={anyWriting || withData.length === 0}
            accessibilityHint="One line per section, written by AI from the numbers shown"
            onPress={() => void write(withData)}
            style={styles.writeButton}
          />
        </View>
      }>
      <View style={styles.sections}>
        <TwoColumns
          left={
            <>
              <ReportSection
                title="Completion"
                icon="checkCircle"
                takeaway={takeaway('completion')}
                summary={
                  server
                    ? completionLine(
                        range,
                        server.map((p) => p?.completed ?? 0),
                        at,
                        chosen.current,
                      )
                    : null
                }
                note={server && completedTotal === 0 ? 'Nothing completed yet' : null}>
                {server
                  ? bars(
                      columns(
                        (i) => server[i]?.completed ?? 0,
                        (v) => String(v ?? 0),
                        (v) => `${v ?? 0} completed`,
                      ),
                    )
                  : serverMissing}
              </ReportSection>

              <ReportSection
                title="Planned vs done"
                icon="target"
                takeaway={takeaway('planned')}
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
                icon="redo"
                takeaway={takeaway('postpones')}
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
                      'warning',
                    )}
                    {serverAt && serverAt.postpones.top.length > 0 ? (
                      <View style={styles.top}>
                        <ThemedText type="small" themeColor="textSecondary">
                          Most postponed this {noun}
                        </ThemedText>
                        {serverAt.postpones.top.map((t) => {
                          const label = `${t.title} · ${t.count}× · ${t.days} ${t.days === 1 ? 'day' : 'days'}`;
                          return taskIds.has(t.taskId) ? (
                            <Pressable key={t.taskId} role="link" onPress={() => openTask(t.taskId)} style={styles.topRow}>
                              <Icon name="redo" size={13} color={theme.warning} />
                              <ThemedText type="small" numberOfLines={1} style={styles.grow}>
                                {label}
                              </ThemedText>
                              <Icon name="chevronRight" size={14} color={theme.textTertiary} />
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
            </>
          }
          right={
            <>
              <ReportSection
                title="Estimates"
                icon="timer"
                takeaway={takeaway('estimates')}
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
                      'q2',
                    )}
                    <ThemedText type="small" themeColor="textSecondary">
                      {sourceSplit(accuracy.total.bySource)}
                    </ThemedText>
                  </>
                ) : null}
                {serverAt ? <ThemedText type="small">{promisesLine(serverAt.promises)}</ThemedText> : serverMissing}
              </ReportSection>

              <ReportSection title="By list and project" icon="layers" takeaway={takeaway('breakdown')} summary={serverAt ? `${name(at)}${chosen.current ? ' so far' : ''}` : null}>
                {serverAt ? (
                  <>
                    <Breakdown key={`l-${range}-${at}`} title="Lists" rows={serverAt.lists} empty={`Nothing done or postponed this ${noun}`} />
                    <Breakdown key={`p-${range}-${at}`} title="Projects" rows={serverAt.projects} empty={`No project work this ${noun}`} />
                  </>
                ) : (
                  serverMissing
                )}
              </ReportSection>
            </>
          }
        />
      </View>
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  reviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: 4,
  },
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
  takeaway: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: 14,
  },
  takeawayHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  takeawayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  writeButton: {
    alignSelf: 'flex-start',
  },
  num: {
    width: 48,
    textAlign: 'right',
  },
});
