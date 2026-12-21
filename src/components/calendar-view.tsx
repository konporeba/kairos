import { router } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { WIDE } from '@/components/matrix-view';
import { MeetingEditor } from '@/components/meeting-editor';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { addDays, type Block, calendarDay, layoutColumns } from '@/lib/calendar-view';
import { buildDayPlan, usableHours } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import { isWorkDay, minutesOf } from '@/lib/settings';
import { formatDay, localDay, type PendingTask, todayTasks } from '@/lib/tasks';

const HOUR = 48; // px per hour
const GUTTER = 40;
const MIN_BLOCK = 20;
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

function BlockView({ block, column, columns, onMeeting }: { block: Block<PendingTask>; column: number; columns: number; onMeeting: (id: string) => void }) {
  const theme = useTheme();
  const height = Math.max(top(block.end) - top(block.start), MIN_BLOCK);
  const position = {
    top: top(block.start),
    height,
    left: `${(column / columns) * 100}%` as const,
    width: `${100 / columns}%` as const,
  };
  if (block.kind === 'meeting') {
    const m = block.meeting;
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Meeting${m.title ? ` ${m.title}` : ''}, ${block.start} to ${block.end}. Edit`}
        onPress={() => onMeeting(m.id)}
        style={[styles.block, position, { backgroundColor: theme.backgroundSelected, borderColor: theme.textSecondary }]}>
        <ThemedText type="small" numberOfLines={height > 30 ? 2 : 1}>
          {block.start} {m.title || 'Meeting'}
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
        style={[styles.block, position, styles.occurrence, { borderColor: theme.textSecondary }]}>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={height > 30 ? 2 : 1}>
          🔁 {block.start} {t.title}
        </ThemedText>
      </Pressable>
    );
  }
  return (
    <Pressable
      role="link"
      accessibilityLabel={`${t.title}, ${block.start} to ${block.end}${block.planned ? ', planned, time not fixed' : ''}${block.conflict ? ', overlaps' : ''}. Opens the task`}
      onPress={() => openTask(t.id)}
      style={[
        styles.block,
        position,
        { backgroundColor: theme.backgroundElement, borderColor: theme.accent, borderLeftWidth: 3, opacity: block.fill ? 0.75 : 1 },
        block.planned ? styles.planned : null,
      ]}>
      <ThemedText type="small" numberOfLines={height > 30 ? 2 : 1}>
        {block.conflict ? '⚠ ' : ''}
        {block.planned ? '~' : ''}
        {block.start} {t.title}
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
        <View style={styles.nav}>
          <Pressable role="button" accessibilityLabel="Earlier" hitSlop={8} onPress={() => setAnchor(addDays(first, -count))}>
            <ThemedText style={{ color: theme.accent }}>‹</ThemedText>
          </Pressable>
          <Pressable role="button" accessibilityLabel="Go to today" onPress={() => setAnchor(null)}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Today
            </ThemedText>
          </Pressable>
          <Pressable role="button" accessibilityLabel="Later" hitSlop={8} onPress={() => setAnchor(addDays(first, count))}>
            <ThemedText style={{ color: theme.accent }}>›</ThemedText>
          </Pressable>
          <ThemedText type="smallBold">{label}</ThemedText>
        </View>
        <View role="radiogroup" aria-label="Days shown" style={choiceStyles.choices}>
          <Choice label="Day" selected={mode === 'day'} onPress={() => choose('day')} />
          <Choice label={wide ? 'Week' : '3 days'} selected={mode === 'multi'} onPress={() => choose('multi')} />
        </View>
        <Pressable role="link" onPress={() => router.push('/week-plan')}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            Plan next 7 days
          </ThemedText>
        </Pressable>
      </View>

      {editing && editedMeeting ? (
        <MeetingEditor key={editing.id} planDate={editing.date} meeting={editedMeeting} onDone={() => setEditing(null)} />
      ) : null}

      <View style={styles.row}>
        <View style={{ width: GUTTER }} />
        {days.map((day) => (
          <View key={day.date} style={styles.dayHead}>
            {count > 1 ? (
              <ThemedText type="smallBold" style={day.date === today ? { color: theme.accent } : undefined}>
                {shortLabel(day.date)}
              </ThemedText>
            ) : null}
            {day.upcoming.map((t) => (
              <Pressable
                key={`occ-${t.id}`}
                role="link"
                accessibilityLabel={`${t.title} repeats. Opens the task`}
                onPress={() => openTask(t.id)}
                style={[styles.allDay, styles.occurrence, { borderColor: theme.textSecondary }]}>
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                  🔁 {t.title}
                </ThemedText>
              </Pressable>
            ))}
            {day.allDay.map((t) => (
              <Pressable
                key={t.id}
                role="link"
                accessibilityLabel={`${t.title}${t.dueTime ? `, due ${t.dueTime}` : ''}. Opens the task`}
                onPress={() => openTask(t.id)}
                style={[styles.allDay, { backgroundColor: theme.backgroundElement }]}>
                <ThemedText type="small" numberOfLines={1}>
                  {t.dueTime ? `${t.dueTime} ` : ''}
                  {t.title}
                </ThemedText>
              </Pressable>
            ))}
          </View>
        ))}
      </View>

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
              <ThemedText key={h} type="small" themeColor="textSecondary" style={[styles.hourLabel, { top: h * HOUR - 8 }]}>
                {h === 0 ? '' : `${String(h).padStart(2, '0')}:00`}
              </ThemedText>
            ))}
          </View>
          {days.map((day) => (
            <View key={day.date} style={[styles.dayCol, { borderLeftColor: theme.backgroundSelected }]}>
              {isWorkDay(day.date, settings) ? (
                <View
                  style={[
                    styles.work,
                    {
                      top: top(hours.workStart),
                      height: top(hours.workEnd) - top(hours.workStart),
                      backgroundColor: theme.backgroundSelected,
                    },
                  ]}
                />
              ) : null}
              {HOURS.map((h) => (
                <View key={h} style={[styles.hourLine, { top: h * HOUR, borderTopColor: theme.backgroundSelected }]} />
              ))}
              {layoutColumns(day.blocks).map(({ block, column, columns }) => (
                <BlockView
                  key={block.kind === 'meeting' ? block.meeting.id : block.kind === 'occurrence' ? `occ-${block.task.id}` : block.task.id}
                  block={block}
                  column={column}
                  columns={columns}
                  onMeeting={(id) => setEditing({ id, date: day.date })}
                />
              ))}
              {day.date === today ? (
                <View
                  accessibilityLabel="Now"
                  style={[styles.nowLine, { top: nowTop, backgroundColor: theme.accent }]}
                />
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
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
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
  },
  dayHead: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.half,
    paddingHorizontal: Spacing.half,
  },
  allDay: {
    paddingHorizontal: Spacing.one,
    paddingVertical: Spacing.half,
    borderRadius: Spacing.one,
  },
  hourLabel: {
    position: 'absolute',
    right: Spacing.one,
    fontSize: 11,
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
    opacity: 0.35,
  },
  hourLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
  },
  block: {
    position: 'absolute',
    paddingHorizontal: Spacing.one,
    paddingVertical: Spacing.half,
    borderWidth: 1,
    borderRadius: Spacing.one,
    overflow: 'hidden',
  },
  planned: {
    borderStyle: 'dashed',
    opacity: 0.85,
  },
  occurrence: {
    borderWidth: 1,
    borderStyle: 'dashed',
    opacity: 0.55,
  },
  nowLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
  },
});
