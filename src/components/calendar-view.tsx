import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { Card } from '@/components/card';
import { WIDE } from '@/components/matrix-view';
import { MeetingEditor } from '@/components/meeting-editor';
import { Segmented } from '@/components/segmented';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { addDays, type Block, calendarDay, layoutColumns } from '@/lib/calendar-view';
import { buildDayPlan, usableHours } from '@/lib/day-plan';
import { quadrantOf } from '@/lib/priority';
import { planFor } from '@/lib/day-plans';
import { isWorkDay, minutesOf } from '@/lib/settings';
import { formatDay, localDay, type PendingTask, todayTasks } from '@/lib/tasks';
import { webOnly } from '@/lib/web-style';

const HOUR = 56; // px per hour
const GUTTER = 48;
const MIN_BLOCK = 22;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

type Mode = 'day' | 'multi';
// The calendar's day / several-days choice, kept for this app run.
let lastMode: Mode = 'day';

const top = (time: string) => (minutesOf(time) / 60) * HOUR;

function shortLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAY_SHORT[new Date(y, m - 1, d).getDay()]} ${d}`;
}

/** Monday of the week holding `date`. */
function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).getDay();
  return addDays(date, weekday === 0 ? -6 : 1 - weekday);
}

function openTask(id: string) {
  router.push({ pathname: '/task/[id]', params: { id } });
}

function BlockView({ block, column, columns, now, onMeeting }: { block: Block<PendingTask>; column: number; columns: number; now: Date; onMeeting: (id: string) => void }) {
  const theme = useTheme();
  const height = Math.max(top(block.end) - top(block.start), MIN_BLOCK);
  const position = {
    top: top(block.start) + 1,
    height: height - 2,
    left: `${(column / columns) * 100}%` as const,
    width: `${100 / columns}%` as const,
  };
  const lines = height > 34 ? 2 : 1;
  const hover = webOnly<ViewStyle>({ cursor: 'pointer', transition: 'filter 120ms ease' });
  if (block.kind === 'meeting') {
    const m = block.meeting;
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Meeting${m.title ? ` ${m.title}` : ''}, ${block.start} to ${block.end}. Edit`}
        onPress={() => onMeeting(m.id)}
        style={[
          styles.block,
          position,
          { backgroundColor: theme.q2Soft, borderLeftColor: theme.q2 },
          webOnly<ViewStyle>({
            backgroundImage: `repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in srgb, ${theme.q2} 9%, transparent) 6px 12px)`,
          }),
          hover,
        ]}>
        <ThemedText type="caption" numberOfLines={lines} style={{ color: theme.q2 }}>
          <ThemedText type="mono" style={[styles.blockTime, { color: theme.q2 }]}>
            {block.start}{' '}
          </ThemedText>
          {m.title || 'Meeting'}
        </ThemedText>
      </Pressable>
    );
  }
  const t = block.task;
  if (block.kind === 'occurrence') {
    return (
      <Pressable
        role="link"
        accessibilityLabel={`${t.title} repeats, ${block.start} to ${block.end}. Opens the task`}
        onPress={() => openTask(t.id)}
        style={[styles.block, position, styles.occurrence, { borderColor: theme.textTertiary, borderLeftColor: theme.textTertiary }, hover]}>
        <ThemedText type="caption" themeColor="textSecondary" numberOfLines={lines}>
          ↻ {block.start} {t.title}
        </ThemedText>
      </Pressable>
    );
  }
  const q = quadrantColours(theme, quadrantOf(t, now).quadrant);
  return (
    <Pressable
      role="link"
      accessibilityLabel={`${t.title}, ${block.start} to ${block.end}${block.planned ? ', planned, time not fixed' : ''}${block.conflict ? ', overlaps' : ''}. Opens the task`}
      onPress={() => openTask(t.id)}
      style={[
        styles.block,
        position,
        { backgroundColor: q.soft, borderLeftColor: q.fg, opacity: block.fill ? 0.8 : 1 },
        block.planned ? [styles.planned, { borderColor: q.fg }] : null,
        block.conflict ? { borderColor: theme.danger, borderWidth: 1.5 } : null,
        hover,
      ]}>
      <ThemedText type="caption" numberOfLines={lines} style={{ color: theme.text }}>
        <ThemedText type="mono" style={[styles.blockTime, { color: q.fg }]}>
          {block.conflict ? '! ' : ''}
          {block.planned ? '~' : ''}
          {block.start}{' '}
        </ThemedText>
        {t.title}
      </ThemedText>
    </Pressable>
  );
}

/**
 * The in-app calendar (S-08): one day or several (3 on a phone, a week on a wide window) as a
 * time grid that opens at the work day. Today shows Today's plan; other days show meetings and
 * fixed tasks, with tasks due that day in the all-day row; days after today also show the tasks
 * planned for them (S-09) as dashed "~" blocks with preview times. Tapping a block opens the
 * task or the meeting editor.
 */
export function CalendarView({ now }: { now: Date }) {
  const theme = useTheme();
  const { tasks, meetings, dayPlans, settings } = useTasks();
  const estimates = useEstimates();
  const wide = useWindowDimensions().width >= WIDE;
  const height = useWindowDimensions().height;
  const today = localDay(now);
  const [mode, setMode] = useState<Mode>(lastMode);
  // null = follow today (also across midnight) until the owner steps to another day.
  const [picked, setAnchor] = useState<string | null>(null);
  const anchor = picked ?? today;
  const [editing, setEditing] = useState<{ id: string; date: string } | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const scrolled = useRef(false);

  const count = mode === 'day' ? 1 : wide ? 7 : 3;
  const first = mode === 'multi' && wide ? mondayOf(anchor) : anchor;

  const stored = useMemo(() => planFor(dayPlans, today), [dayPlans, today]);
  const plan = useMemo(
    () => buildDayPlan({ tasks, meetings, settings, plan: stored, now, estimates }),
    [tasks, meetings, settings, stored, now, estimates],
  );
  const onToday = useMemo(() => new Set(todayTasks(tasks, now).map((t) => t.id)), [tasks, now]);
  const days = useMemo(
    () =>
      Array.from({ length: count }, (_, i) =>
        calendarDay(addDays(first, i), { tasks, meetings, plan, now, settings, onToday, estimates }),
      ),
    [first, count, tasks, meetings, plan, now, settings, onToday, estimates],
  );
  const hours = usableHours(settings);
  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR;
  const editedMeeting = editing ? meetings.find((m) => m.id === editing.id) : undefined;

  const choose = (next: Mode) => {
    lastMode = next;
    setMode(next);
  };
  const label =
    count === 1 ? formatDay(first, null, now) : `${shortLabel(first)} – ${shortLabel(days[days.length - 1].date)}`;

  return (
    <View style={styles.wrap}>
      <View style={styles.controls}>
        <View style={[styles.nav, styles.navMain]}>
          <IconButton icon="chevronLeft" size="sm" variant="outline" accessibilityLabel="Earlier" onPress={() => setAnchor(addDays(first, -count))} />
          <IconButton icon="chevronRight" size="sm" variant="outline" accessibilityLabel="Later" onPress={() => setAnchor(addDays(first, count))} />
          <ThemedText type="headline" numberOfLines={1} style={styles.label}>
            {label}
          </ThemedText>
          {picked !== null && picked !== today ? (
            <Button label="Today" size="sm" variant="soft" accessibilityLabel="Go to today" onPress={() => setAnchor(null)} />
          ) : null}
        </View>
        <View style={styles.nav}>
          <Segmented
            size="sm"
            fit
            accessibilityLabel="Days shown"
            segments={[
              { value: 'day', label: 'Day' },
              { value: 'multi', label: wide ? 'Week' : '3 days' },
            ]}
            value={mode}
            onChange={choose}
          />
          <Button label="Plan 7 days" icon="calendar" size="sm" variant="secondary" role="link" onPress={() => router.push('/week-plan')} />
        </View>
      </View>

      {editing && editedMeeting ? (
        <MeetingEditor key={editing.id} planDate={editing.date} meeting={editedMeeting} onDone={() => setEditing(null)} />
      ) : null}

      <Card padded={false} style={styles.frame}>
      {count > 1 || days.some((d) => d.allDay.length > 0 || d.upcoming.length > 0) ? (
      <View style={[styles.row, styles.headRow, { borderBottomColor: theme.border }]}>
        <View style={{ width: GUTTER }} />
        {days.map((day) => (
          <View key={day.date} style={styles.dayHead}>
            {count > 1 ? (
              <View style={styles.dayLabel}>
                <ThemedText type="kicker" style={{ color: day.date === today ? theme.accent : theme.textTertiary }}>
                  {weekdayOf(day.date)}
                </ThemedText>
                <View style={[styles.dayNumber, day.date === today ? { backgroundColor: theme.accent } : null]}>
                  <ThemedText type="headline" style={{ color: day.date === today ? theme.onAccent : theme.text }}>
                    {Number(day.date.slice(8))}
                  </ThemedText>
                </View>
              </View>
            ) : null}
            {day.upcoming.map((t) => (
              <Pressable
                key={`occ-${t.id}`}
                role="link"
                accessibilityLabel={`${t.title} repeats. Opens the task`}
                onPress={() => openTask(t.id)}
                style={[styles.allDay, styles.occurrence, { borderColor: theme.textTertiary }]}>
                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                  ↻ {t.title}
                </ThemedText>
              </Pressable>
            ))}
            {day.allDay.map((t) => (
              <Pressable
                key={t.id}
                role="link"
                accessibilityLabel={`${t.title}${t.dueTime ? `, due ${t.dueTime}` : ''}. Opens the task`}
                onPress={() => openTask(t.id)}
                style={[styles.allDay, { backgroundColor: quadrantColours(theme, quadrantOf(t, now).quadrant).soft }]}>
                <ThemedText type="caption" numberOfLines={1}>
                  {t.dueTime ? `${t.dueTime} ` : ''}
                  {t.title}
                </ThemedText>
              </Pressable>
            ))}
          </View>
        ))}
      </View>
      ) : null}

      <ScrollView
        ref={scroller}
        style={{ height: Math.max(height * 0.6, 280) }}
        nestedScrollEnabled
        onLayout={() => {
          if (scrolled.current) return;
          scrolled.current = true;
          scroller.current?.scrollTo({ y: Math.max(top(hours.workStart) - HOUR / 2, 0), animated: false });
        }}>
        <View style={[styles.row, { height: 24 * HOUR }]}>
          <View style={{ width: GUTTER }}>
            {HOURS.map((h) => (
              <ThemedText key={h} type="mono" themeColor="textTertiary" style={[styles.hourLabel, { top: h * HOUR - 7 }]}>
                {h === 0 ? '' : `${String(h).padStart(2, '0')}:00`}
              </ThemedText>
            ))}
          </View>
          {days.map((day) => (
            <View key={day.date} style={[styles.dayCol, { borderLeftColor: theme.border }]}>
              {isWorkDay(day.date, settings) ? (
                <View
                  style={[
                    styles.work,
                    {
                      top: top(hours.workStart),
                      height: top(hours.workEnd) - top(hours.workStart),
                      backgroundColor: theme.accentSoft,
                    },
                  ]}
                />
              ) : null}
              {HOURS.map((h) => (
                <View key={h} style={[styles.hourLine, { top: h * HOUR, borderTopColor: theme.border }]} />
              ))}
              {layoutColumns(day.blocks).map(({ block, column, columns }) => (
                <BlockView
                  key={block.kind === 'meeting' ? block.meeting.id : block.kind === 'occurrence' ? `occ-${block.task.id}` : block.task.id}
                  block={block}
                  column={column}
                  columns={columns}
                  now={now}
                  onMeeting={(id) => setEditing({ id, date: day.date })}
                />
              ))}
              {day.date === today ? (
                <View accessibilityLabel="Now" style={[styles.nowLine, { top: nowTop, backgroundColor: theme.danger }]}>
                  <View style={[styles.nowDot, { backgroundColor: theme.danger }]} />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>
      </Card>
    </View>
  );
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function weekdayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return WEEKDAY[new Date(y, m - 1, d).getDay()];
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.three - 4,
  },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
  },
  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  navMain: {
    flexShrink: 1,
  },
  label: {
    flexShrink: 1,
    marginLeft: Spacing.one,
  },
  frame: {
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
  },
  headRow: {
    paddingVertical: Spacing.two,
    paddingRight: Spacing.one,
    borderBottomWidth: 1,
  },
  dayHead: {
    flex: 1,
    minWidth: 0,
    gap: 3,
    paddingHorizontal: 3,
  },
  dayLabel: {
    alignItems: 'center',
    gap: 2,
    paddingBottom: 2,
  },
  dayNumber: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  allDay: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: Radius.sm,
  },
  hourLabel: {
    position: 'absolute',
    right: Spacing.two,
    fontSize: 10,
  },
  dayCol: {
    flex: 1,
    minWidth: 0,
    borderLeftWidth: 1,
    position: 'relative',
  },
  work: {
    position: 'absolute',
    left: 0,
    right: 0,
    opacity: 0.45,
  },
  hourLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
  },
  block: {
    position: 'absolute',
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginHorizontal: 2,
    borderLeftWidth: 3,
    borderRadius: Radius.sm,
    overflow: 'hidden',
  },
  blockTime: {
    fontSize: 10,
    fontWeight: 600,
  },
  planned: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderStyle: 'dashed',
    opacity: 0.85,
  },
  occurrence: {
    borderWidth: 1,
    borderStyle: 'dashed',
    opacity: 0.6,
  },
  nowLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
  },
  nowDot: {
    position: 'absolute',
    left: -5,
    top: -4,
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});
