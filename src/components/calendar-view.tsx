import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type HostInstance, Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { CheckCircle } from '@/components/check-circle';
import { Icon } from '@/components/icon';
import { WIDE } from '@/components/matrix-view';
import { MeetingEditor } from '@/components/meeting-editor';
import { useOpenTask } from '@/components/open-task';
import { Segmented } from '@/components/segmented';
import { Sheet } from '@/components/sheet';
import { openTaskMenu } from '@/components/task-menu';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useContextMenu } from '@/hooks/use-context-menu';
import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { allDayLanes, clock, HOUR_DEFAULT, HOUR_MAX, HOUR_MIN, isoWeek, moveFields, snapMinutes, spansDays, zoomed } from '@/lib/calendar-grid';
import { addDays, type Block, calendarDay, layoutColumns } from '@/lib/calendar-view';
import { buildDayPlan, usableHours } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import { daysBetween } from '@/lib/date-picker';
import { readPref, writePref } from '@/lib/device-prefs';
import { quadrantOf } from '@/lib/priority';
import { isWorkDay, minutesOf } from '@/lib/settings';
import { localDay, type PendingTask, todayTasks } from '@/lib/tasks';
import { webOnly } from '@/lib/web-style';

const GUTTER = 52;
const LANE = 24;
const LANES_FOLDED = 3;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

type Mode = 'day' | 'three' | 'week';
const MODE_PREF = 'kairos-calendar-mode';
const HOUR_PREF = 'kairos-calendar-hour';

/** A grid range picked by a click or a drag, for a new task. */
type Slot = { date: string; start: number; end: number };

/** What the pointer is doing on the grid (web). */
type Drag =
  | { kind: 'create'; date: string; anchor: number; start: number; end: number; x: number; y: number; moved: boolean }
  | { kind: 'tap'; date: string; start: number; x: number; y: number }
  | { kind: 'move'; id: string; from: string; origin: number; date: string; grab: number; start: number; length: number; x: number; y: number; moved: boolean }
  | { kind: 'resize'; id: string; date: string; start: number; end: number };

type Column = { date: string; left: number; right: number; top: number };

/** DOM data attributes on the web (react-native-web's `dataSet`), read by the grid's pointer handler. */
const data = (set: Record<string, string>) => (Platform.OS === 'web' ? ({ dataSet: set } as object) : {});

function weekdayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return DAY_SHORT[new Date(y, m - 1, d).getDay()];
}

/** Monday of the week holding `date`. */
function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).getDay();
  return addDays(date, weekday === 0 ? -6 : 1 - weekday);
}

/** "December 2026", or "Dec 2026 – Jan 2027" for days across two months. */
function monthLabel(first: string, last: string): string {
  const [y1, m1] = first.split('-').map(Number);
  const [y2, m2] = last.split('-').map(Number);
  if (y1 === y2 && m1 === m2) return `${MONTHS[m1 - 1]} ${y1}`;
  return `${MONTHS[m1 - 1].slice(0, 3)}${y1 === y2 ? '' : ` ${y1}`} – ${MONTHS[m2 - 1].slice(0, 3)} ${y2}`;
}

function dayTitle(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${weekdayOf(date)} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
}

function initialMode(wide: boolean): Mode {
  const saved = readPref(MODE_PREF);
  if (saved === 'day' || saved === 'three' || saved === 'week') return saved;
  return wide ? 'week' : 'day';
}

function initialHour(): number {
  const saved = Number(readPref(HOUR_PREF));
  return Number.isFinite(saved) && saved >= HOUR_MIN && saved <= HOUR_MAX ? saved : HOUR_DEFAULT;
}

type BlockProps = {
  block: Block<PendingTask>;
  column: number;
  columns: number;
  hour: number;
  now: Date;
  dimmed: boolean;
  onMeeting: (id: string) => void;
  justDragged: () => boolean;
};

/** A block in a day's column, like TickTick's: tinted by priority, a tick, the title and its times. */
function BlockView({ block, column, columns, hour, now, dimmed, onMeeting, justDragged }: BlockProps) {
  const theme = useTheme();
  const openTask = useOpenTask();
  const completeTask = useCompleteTask();
  const task = block.kind === 'meeting' ? null : block.task;
  const menuRef = useContextMenu(task && block.kind === 'task' ? () => openTaskMenu(task.id) : undefined);
  const top = (minutesOf(block.start) / 60) * hour;
  const height = Math.max(((minutesOf(block.end) - minutesOf(block.start)) / 60) * hour, 20);
  const position = {
    top: top + 1,
    height: height - 2,
    left: `${(column / columns) * 100}%` as const,
    width: `${100 / columns}%` as const,
  };
  const tall = height >= 40;
  const hover = webOnly<ViewStyle>({ cursor: 'pointer' });

  if (block.kind === 'meeting') {
    const m = block.meeting;
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Meeting${m.title ? ` ${m.title}` : ''}, ${block.start} to ${block.end}. Edit`}
        onPress={() => onMeeting(m.id)}
        {...data({ static: '1' })}
        style={[
          styles.block,
          position,
          { backgroundColor: theme.q2Soft, borderLeftColor: theme.q2 },
          webOnly<ViewStyle>({
            backgroundImage: `repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in srgb, ${theme.q2} 9%, transparent) 6px 12px)`,
          }),
          hover,
        ]}>
        <ThemedText type="caption" numberOfLines={tall ? 2 : 1} style={{ color: theme.q2 }}>
          {m.title || 'Meeting'}
        </ThemedText>
        {tall ? (
          <ThemedText type="mono" style={[styles.blockTime, { color: theme.q2 }]}>
            {block.start}–{block.end}
          </ThemedText>
        ) : null}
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
        {...data({ static: '1' })}
        style={[styles.block, position, styles.occurrence, { borderColor: theme.textTertiary, borderLeftColor: theme.textTertiary }, hover]}>
        <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
          ↻ {t.title}
        </ThemedText>
      </Pressable>
    );
  }

  const q = quadrantOf(t, now).quadrant;
  const c = quadrantColours(theme, q);
  // Not fixed at its own time: placed by the AI day plan (today) or planned for that day.
  const byPlan = !block.fixed;
  return (
    <View
      ref={menuRef as never}
      {...data({ block: t.id, start: String(minutesOf(block.start)), length: String(Math.max(15, minutesOf(block.end) - minutesOf(block.start))) })}
      style={[
        styles.block,
        position,
        { backgroundColor: c.soft, borderLeftColor: c.fg, opacity: dimmed ? 0.35 : block.fill ? 0.85 : 1 },
        byPlan ? [styles.planned, { borderColor: c.fg }] : null,
        block.conflict ? { borderColor: theme.danger, borderWidth: 1.5 } : null,
        webOnly<ViewStyle>({ cursor: 'grab' }),
      ]}>
      <View style={styles.blockRow}>
        <View {...data({ check: '1' })} style={styles.blockCheck}>
          <CheckCircle done={false} quadrant={q} size={14} accessibilityLabel={`Complete "${t.title}"`} onPress={() => void completeTask(t, true)} />
        </View>
        <Pressable
          role="link"
          accessibilityLabel={`${t.title}, ${block.start} to ${block.end}${byPlan ? ', placed by your plan' : ''}${block.conflict ? ', overlaps' : ''}. Opens the task; drag to move it`}
          onPress={() => !justDragged() && openTask(t.id)}
          onLongPress={() => openTaskMenu(t.id)}
          style={styles.blockBody}>
          <ThemedText type="caption" numberOfLines={tall ? Math.max(1, Math.floor((height - 22) / 16)) : 1} style={[styles.blockTitle, { color: theme.text }]}>
            {byPlan ? '✦ ' : ''}
            {block.conflict ? '! ' : ''}
            {t.title}
            {tall ? '' : ` · ${block.start}`}
          </ThemedText>
          {tall ? (
            <ThemedText type="mono" style={[styles.blockTime, { color: c.fg }]}>
              {block.start}–{block.end}
            </ThemedText>
          ) : null}
        </Pressable>
      </View>
      <View {...data({ resize: '1' })} style={[styles.resize, webOnly<ViewStyle>({ cursor: 'ns-resize' })]} />
    </View>
  );
}

/** A bar in the all-day row: a task due that day, a coming repeat, or a task over several days. */
function AllDayBar({ task, from, to, count, lane, kind, now }: { task: PendingTask; from: number; to: number; count: number; lane: number; kind: 'task' | 'repeat'; now: Date }) {
  const theme = useTheme();
  const openTask = useOpenTask();
  const completeTask = useCompleteTask();
  const menuRef = useContextMenu(kind === 'task' ? () => openTaskMenu(task.id) : undefined);
  const q = quadrantOf(task, now).quadrant;
  const c = quadrantColours(theme, q);
  return (
    <View
      ref={menuRef as never}
      style={[
        styles.bar,
        {
          top: lane * LANE,
          left: `${(from / count) * 100}%`,
          width: `${((to - from + 1) / count) * 100}%`,
        },
      ]}>
      <View
        style={[
          styles.barInner,
          kind === 'repeat' ? [styles.occurrence, { borderColor: theme.textTertiary }] : { backgroundColor: c.soft, borderLeftColor: c.fg, borderLeftWidth: 3 },
        ]}>
        {kind === 'task' ? <CheckCircle done={false} quadrant={q} size={13} accessibilityLabel={`Complete "${task.title}"`} onPress={() => void completeTask(task, true)} /> : null}
        <Pressable role="link" accessibilityLabel={`${task.title}. Opens the task`} onPress={() => openTask(task.id)} style={[styles.flex, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
          <ThemedText type="caption" numberOfLines={1} style={{ color: kind === 'repeat' ? theme.textSecondary : theme.text }}>
            {kind === 'repeat' ? '↻ ' : ''}
            {task.title}
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The in-app calendar (S-08), as TickTick lays it out: a day, 3 days or a week (Monday first,
 * with its ISO week number), an all-day row where tasks over several days run as bars, and a
 * time grid zoomed with − / + (or Ctrl/⌘ and the wheel), opening at the work day or now. Today
 * shows Today's AI plan: blocks it placed carry ✦ and a dashed edge; tasks at their own time
 * (a start time, or a due time as TickTick means it) are solid. Days after today show the tasks
 * planned for them (S-09). On the web: drag on an empty part of the grid to add a task for that
 * time (a click adds 30 minutes), drag a block to move it, drag its lower edge to change its
 * length; a tap on a phone adds a task at that time. Right-click a task for its menu.
 */
export function CalendarView({ now }: { now: Date }) {
  const theme = useTheme();
  const { tasks, meetings, dayPlans, settings, update, capture } = useTasks();
  const estimates = useEstimates();
  const { width, height: windowHeight } = useWindowDimensions();
  const wide = width >= WIDE;
  const today = localDay(now);
  const [mode, setMode] = useState<Mode>(() => initialMode(wide));
  const [hour, setHour] = useState(initialHour);
  // null = follow today (also across midnight) until the owner steps to another day.
  const [picked, setAnchor] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; date: string } | null>(null);
  const [adding, setAdding] = useState<Slot | null>(null);
  const [text, setText] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [allLanes, setAllLanes] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const grid = useRef<HostInstance | null>(null);
  const scrolled = useRef(false);
  const lastDrag = useRef(0);
  const pendingScroll = useRef<number | null>(null);

  const shown: Mode = wide ? mode : mode === 'week' ? 'three' : mode;
  const count = shown === 'day' ? 1 : shown === 'three' ? 3 : 7;
  const anchor = picked ?? today;
  const first = shown === 'week' ? mondayOf(anchor) : anchor;
  const last = addDays(first, count - 1);

  const stored = useMemo(() => planFor(dayPlans, today), [dayPlans, today]);
  const plan = useMemo(() => buildDayPlan({ tasks, meetings, settings, plan: stored, now, estimates }), [tasks, meetings, settings, stored, now, estimates]);
  const onToday = useMemo(() => new Set(todayTasks(tasks, now).map((t) => t.id)), [tasks, now]);
  const days = useMemo(
    () => Array.from({ length: count }, (_, i) => calendarDay(addDays(first, i), { tasks, meetings, plan, now, settings, onToday, estimates })),
    [first, count, tasks, meetings, plan, now, settings, onToday, estimates],
  );
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  // The all-day row: tasks over several days as bars, then each day's untimed tasks and repeats.
  const lanes = useMemo(() => {
    const spans = tasks.filter((t) => !t.deletedAt && !t.completedAt && spansDays(t) && (t.startDate as string) <= last && (t.dueDate as string) >= first);
    const spanIds = new Set(spans.map((t) => t.id));
    const items: { item: { task: PendingTask; kind: 'task' | 'repeat' }; from: number; to: number }[] = spans.map((t) => ({
      item: { task: t, kind: 'task' },
      from: Math.max(0, daysBetween(first, t.startDate as string)),
      to: Math.min(count - 1, daysBetween(first, t.dueDate as string)),
    }));
    days.forEach((day, i) => {
      for (const t of day.allDay) if (!spanIds.has(t.id)) items.push({ item: { task: t, kind: 'task' }, from: i, to: i });
      for (const t of day.upcoming) items.push({ item: { task: t, kind: 'repeat' }, from: i, to: i });
    });
    return allDayLanes(items);
  }, [tasks, days, first, last, count]);
  const laneCount = lanes.reduce((n, l) => Math.max(n, l.lane + 1), 0);
  const visibleLanes = allLanes ? laneCount : Math.min(laneCount, LANES_FOLDED);
  const hours = usableHours(settings);
  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * hour;
  const editedMeeting = editing ? meetings.find((m) => m.id === editing.id) : undefined;
  const showsToday = days.some((d) => d.date === today);

  // Latest values for the grid's DOM handlers (attached once).
  const live = useRef({ hour, byId, update, wide });
  useEffect(() => {
    live.current = { hour, byId, update, wide };
  });

  const choose = (next: Mode) => {
    writePref(MODE_PREF, next);
    setMode(next);
  };
  const zoom = (direction: 1 | -1, focusY?: number) => {
    const next = zoomed(hour, direction);
    if (next === hour) return;
    const node = (scroller.current as unknown as { getScrollableNode?: () => { scrollTop: number; clientHeight: number } } | null)?.getScrollableNode?.();
    if (node) {
      const y = focusY ?? node.clientHeight / 2;
      pendingScroll.current = ((node.scrollTop + y) * next) / hour - y;
    }
    writePref(HOUR_PREF, String(next));
    setHour(next);
  };
  const zoomRef = useRef(zoom);
  useEffect(() => {
    zoomRef.current = zoom;
  });
  // Keep the point under the wheel (or the middle) in place after a zoom.
  useEffect(() => {
    if (pendingScroll.current === null) return;
    scroller.current?.scrollTo({ y: Math.max(0, pendingScroll.current), animated: false });
    pendingScroll.current = null;
  }, [hour]);

  // Ctrl/⌘ + wheel zooms the grid (web).
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = (scroller.current as unknown as { getScrollableNode?: () => HTMLElementLike } | null)?.getScrollableNode?.();
    if (!node) return;
    const onWheel = (e: WheelLike) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = node.getBoundingClientRect();
      zoomRef.current(e.deltaY < 0 ? 1 : -1, e.clientY - rect.top);
    };
    node.addEventListener('wheel', onWheel as never, { passive: false });
    return () => node.removeEventListener('wheel', onWheel as never);
  }, []);

  // Drag to create, move and resize (web): one handler on the grid reads the data attributes.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = grid.current as unknown as HTMLElementLike | null;
    const win = globalThis as unknown as HTMLElementLike;
    if (!node) return;
    let state: Drag | null = null;
    let columns: Column[] = [];
    const measure = () =>
      Array.from(node.querySelectorAll('[data-day]')).map((el) => {
        const r = el.getBoundingClientRect();
        return { date: el.getAttribute('data-day') as string, left: r.left, right: r.right, top: r.top };
      });
    const columnAt = (x: number): Column | undefined => columns.find((c) => x >= c.left && x < c.right) ?? (x < (columns[0]?.left ?? 0) ? columns[0] : columns[columns.length - 1]);
    const minuteAt = (c: Column, y: number) => ((y - c.top) / live.current.hour) * 60;
    const far = (s: { x: number; y: number }, e: PointerLike, px: number) => Math.abs(e.clientX - s.x) > px || Math.abs(e.clientY - s.y) > px;

    const move = (e: PointerLike) => {
      if (!state) return;
      if (state.kind === 'create') {
        const c = columns.find((col) => col.date === state?.date);
        if (!c) return;
        const at = snapMinutes(minuteAt(c, e.clientY));
        const moved = state.moved || far(state, e, 4);
        state = { ...state, moved, start: Math.min(state.anchor, at), end: Math.max(state.anchor, at) + 15 };
        setDrag(state);
      } else if (state.kind === 'move') {
        if (!state.moved && !far(state, e, 4)) return;
        const c = columnAt(e.clientX);
        if (!c) return;
        // To the nearest 15 minutes (a drop lands where the block's top is).
        const start = Math.max(0, Math.min(24 * 60 - state.length, snapMinutes(minuteAt(c, e.clientY) - state.grab + 7.5)));
        state = { ...state, moved: true, date: c.date, start };
        setDrag(state);
      } else if (state.kind === 'resize') {
        const c = columns.find((col) => col.date === state?.date);
        if (!c) return;
        const end = Math.max(state.start + 15, Math.min(24 * 60, Math.round(minuteAt(c, e.clientY) / 15) * 15));
        state = { ...state, end };
        setDrag(state);
      }
    };
    const up = (e: PointerLike) => {
      const s = state;
      state = null;
      win.removeEventListener('pointermove', move as never);
      win.removeEventListener('pointerup', up as never);
      if (!s) return;
      if (s.kind === 'create') {
        setDrag(null);
        setText('');
        setAdding({ date: s.date, start: s.start, end: s.moved ? s.end : s.start + 30 });
      } else if (s.kind === 'tap') {
        if (far(s, e, 8)) return;
        setText('');
        setAdding({ date: s.date, start: s.start, end: s.start + 30 });
      } else if (s.kind === 'move') {
        setDrag(null);
        if (!s.moved) return;
        lastDrag.current = Date.now();
        const task = live.current.byId.get(s.id);
        if (task && !(s.date === s.from && s.start === s.origin)) void live.current.update(s.id, moveFields(task, s.from, s.date, clock(s.start)));
      } else if (s.kind === 'resize') {
        setDrag(null);
        lastDrag.current = Date.now();
        void live.current.update(s.id, { duration_minutes: s.end - s.start });
      }
    };
    const down = (e: PointerLike) => {
      if (e.button !== 0) return;
      const target = e.target as ElementLike;
      if (target.closest('[data-check]') || target.closest('[data-static]')) return;
      columns = measure();
      const dayEl = target.closest('[data-day]');
      const c = dayEl ? columns.find((col) => col.date === dayEl.getAttribute('data-day')) : undefined;
      if (!c) return;
      const minute = minuteAt(c, e.clientY);
      const blockEl = target.closest('[data-block]');
      const mouse = e.pointerType === 'mouse';
      if (blockEl) {
        if (!mouse) return; // a finger scrolls; a tap opens the task
        const id = blockEl.getAttribute('data-block') as string;
        const top = Number(blockEl.getAttribute('data-start'));
        const length = Number(blockEl.getAttribute('data-length'));
        e.preventDefault();
        state = target.closest('[data-resize]')
          ? { kind: 'resize', id, date: c.date, start: top, end: top + length }
          : { kind: 'move', id, from: c.date, origin: top, date: c.date, grab: Math.max(0, minute - top), start: top, length, x: e.clientX, y: e.clientY, moved: false };
      } else if (mouse) {
        e.preventDefault();
        const at = snapMinutes(minute);
        state = { kind: 'create', date: c.date, anchor: at, start: at, end: at + 15, x: e.clientX, y: e.clientY, moved: false };
        setDrag(state);
      } else {
        state = { kind: 'tap', date: c.date, start: snapMinutes(minute), x: e.clientX, y: e.clientY };
      }
      win.addEventListener('pointermove', move as never);
      win.addEventListener('pointerup', up as never);
    };
    node.addEventListener('pointerdown', down as never);
    return () => {
      node.removeEventListener('pointerdown', down as never);
      win.removeEventListener('pointermove', move as never);
      win.removeEventListener('pointerup', up as never);
    };
  }, []);

  const add = async () => {
    if (!adding || !text.trim()) return;
    const slot = adding;
    setAdding(null);
    // The grid's time is the owner's pick; a date written in the text wins, as in quick add.
    await capture(text, [], { picked: { due_date: slot.date, due_time: clock(slot.start), duration_minutes: slot.end - slot.start } });
    setText('');
  };
  const addAt = (date: string) => {
    const at = date === today ? Math.min(23 * 60, Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30) : minutesOf(hours.workStart);
    setText('');
    setAdding({ date, start: at, end: at + 30 });
  };

  const selection: Slot | null = drag?.kind === 'create' ? drag : adding;
  const justDragged = () => Date.now() - lastDrag.current < 400;

  return (
    <View style={styles.wrap}>
      <View style={styles.toolbar}>
        <View style={styles.titleRow}>
          <ThemedText type="subtitle" numberOfLines={1} style={styles.month}>
            {monthLabel(first, last)}
          </ThemedText>
          <View style={[styles.week, { backgroundColor: theme.backgroundSelected }]}>
            <ThemedText type="mono" themeColor="textSecondary" style={styles.weekText}>
              W{isoWeek(first)}
            </ThemedText>
          </View>
        </View>
        <View style={styles.controls}>
          <Button label="Day plan" icon="sparkles" size="sm" variant="soft" role="link" accessibilityHint="Today's AI plan: approve or adjust where each task goes" onPress={() => router.push('/plan')} />
          <Button label="Plan 7 days" icon="calendar" size="sm" variant="secondary" role="link" accessibilityHint="The AI's plan for the coming days, to review and approve" onPress={() => router.push('/week-plan')} />
          <View style={styles.group}>
            <IconButton icon="minus" size="sm" variant="outline" accessibilityLabel="Zoom out" onPress={() => zoom(-1)} />
            <IconButton icon="plus" size="sm" variant="outline" accessibilityLabel="Zoom in (Ctrl or ⌘ and the wheel)" onPress={() => zoom(1)} />
          </View>
          <Segmented
            size="sm"
            fit
            accessibilityLabel="Days shown"
            segments={wide ? [{ value: 'day', label: 'Day' }, { value: 'three', label: '3 days' }, { value: 'week', label: 'Week' }] : [{ value: 'day', label: 'Day' }, { value: 'three', label: '3 days' }]}
            value={shown}
            onChange={choose}
          />
          <View style={styles.group}>
            <IconButton icon="chevronLeft" size="sm" variant="outline" accessibilityLabel="Earlier" onPress={() => setAnchor(addDays(first, -count))} />
            <Button label="Today" size="sm" variant={showsToday ? 'ghost' : 'soft'} accessibilityLabel="Go to today" onPress={() => setAnchor(null)} />
            <IconButton icon="chevronRight" size="sm" variant="outline" accessibilityLabel="Later" onPress={() => setAnchor(addDays(first, count))} />
          </View>
          <IconButton icon="plus" size="sm" variant="primary" accessibilityLabel="Add a task at a time" onPress={() => addAt(showsToday ? today : first)} />
        </View>
      </View>

      <View style={[styles.frame, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
        <View style={[styles.row, styles.headRow, { borderBottomColor: theme.border }]}>
          <View style={[styles.gutter, styles.gutterHead]}>
            <ThemedText type="mono" themeColor="textTertiary" style={styles.weekText}>
              W{isoWeek(first)}
            </ThemedText>
          </View>
          {days.map((day) => {
            const isToday = day.date === today;
            return (
              <View key={day.date} style={[styles.dayHead, { borderLeftColor: theme.border }]}>
                <ThemedText type="small" style={{ color: isToday ? theme.accent : theme.textSecondary }}>
                  {weekdayOf(day.date)}
                </ThemedText>
                <View style={[styles.dayNumber, isToday ? { backgroundColor: theme.accent } : null]}>
                  <ThemedText type="smallBold" style={{ color: isToday ? theme.onAccent : theme.text }}>
                    {Number(day.date.slice(8))}
                  </ThemedText>
                </View>
              </View>
            );
          })}
        </View>
        {laneCount > 0 ? (
          <View style={[styles.row, styles.allDayRow, { borderBottomColor: theme.border }]}>
            <View style={[styles.gutter, styles.allDayGutter]}>
              <ThemedText type="caption" themeColor="textTertiary">
                All day
              </ThemedText>
              {laneCount > LANES_FOLDED ? (
                <Pressable role="button" accessibilityLabel={allLanes ? 'Show fewer' : `Show all ${lanes.length}`} onPress={() => setAllLanes((v) => !v)} hitSlop={6}>
                  <Icon name={allLanes ? 'chevronUp' : 'chevronDown'} size={14} color={theme.textSecondary} />
                </Pressable>
              ) : null}
            </View>
            <View style={[styles.flex, { height: visibleLanes * LANE + 2 }]}>
              {lanes
                .filter((l) => l.lane < visibleLanes)
                .map((l) => (
                  <AllDayBar key={`${l.item.kind}-${l.item.task.id}-${l.from}`} task={l.item.task} kind={l.item.kind} from={l.from} to={l.to} count={count} lane={l.lane} now={now} />
                ))}
              {!allLanes && laneCount > LANES_FOLDED ? (
                <ThemedText type="caption" themeColor="textTertiary" style={styles.more}>
                  +{lanes.filter((l) => l.lane >= LANES_FOLDED).length} more
                </ThemedText>
              ) : null}
            </View>
          </View>
        ) : null}

        <ScrollView
          ref={scroller}
          style={[styles.flex, { minHeight: Math.max(280, windowHeight * 0.4) }]}
          nestedScrollEnabled
          onLayout={() => {
            if (scrolled.current) return;
            scrolled.current = true;
            const nowMin = now.getHours() * 60 + now.getMinutes();
            const from = showsToday ? Math.min(minutesOf(hours.workStart), nowMin - 60) : minutesOf(hours.workStart);
            scroller.current?.scrollTo({ y: Math.max(((from - 30) / 60) * hour, 0), animated: false });
          }}>
          <View ref={grid} style={[styles.row, { height: 24 * hour }, webOnly<ViewStyle>({ userSelect: 'none' })]}>
            <View style={styles.gutter}>
              {HOURS.map((h) => (
                <ThemedText key={h} type="mono" themeColor="textTertiary" style={[styles.hourLabel, { top: h * hour - 7 }]}>
                  {h === 0 ? '' : `${String(h).padStart(2, '0')}:00`}
                </ThemedText>
              ))}
            </View>
            {days.map((day) => {
              const moving = drag?.kind === 'move' && drag.moved ? drag : null;
              const resizing = drag?.kind === 'resize' ? drag : null;
              return (
                <View key={day.date} {...data({ day: day.date })} style={[styles.dayCol, { borderLeftColor: theme.border }, webOnly<ViewStyle>({ cursor: 'cell' })]}>
                  {isWorkDay(day.date, settings) ? (
                    <View
                      pointerEvents="none"
                      style={[styles.work, { top: (minutesOf(hours.workStart) / 60) * hour, height: ((minutesOf(hours.workEnd) - minutesOf(hours.workStart)) / 60) * hour, backgroundColor: theme.accentSoft }]}
                    />
                  ) : null}
                  {HOURS.map((h) => (
                    <View key={h} pointerEvents="none" style={[styles.hourLine, { top: h * hour, borderTopColor: theme.border }]} />
                  ))}
                  {hour >= 80
                    ? HOURS.map((h) => <View key={`half-${h}`} pointerEvents="none" style={[styles.hourLine, styles.halfLine, { top: h * hour + hour / 2, borderTopColor: theme.border }]} />)
                    : null}
                  {layoutColumns(day.blocks).map(({ block, column, columns }) => {
                    const key = block.kind === 'meeting' ? block.meeting.id : block.kind === 'occurrence' ? `occ-${block.task.id}` : block.task.id;
                    const isMoved = block.kind === 'task' && moving?.id === block.task.id;
                    const resized = block.kind === 'task' && resizing?.id === block.task.id ? { ...block, end: clock(resizing.end) } : block;
                    return (
                      <BlockView
                        key={key}
                        block={resized}
                        column={column}
                        columns={columns}
                        hour={hour}
                        now={now}
                        dimmed={isMoved}
                        onMeeting={(id) => setEditing({ id, date: day.date })}
                        justDragged={justDragged}
                      />
                    );
                  })}
                  {moving && moving.date === day.date ? (
                    <View pointerEvents="none" style={[styles.ghost, { top: (moving.start / 60) * hour, height: (moving.length / 60) * hour, borderColor: theme.accent, backgroundColor: theme.accentSoft }]}>
                      <ThemedText type="mono" style={[styles.blockTime, { color: theme.accent }]}>
                        {clock(moving.start)}–{clock(moving.start + moving.length)}
                      </ThemedText>
                    </View>
                  ) : null}
                  {selection && selection.date === day.date ? (
                    <View pointerEvents="none" style={[styles.ghost, { top: (selection.start / 60) * hour, height: ((selection.end - selection.start) / 60) * hour, borderColor: theme.accent, backgroundColor: theme.accentSoft }]}>
                      <ThemedText type="mono" style={[styles.blockTime, { color: theme.accent }]}>
                        {clock(selection.start)}–{clock(selection.end)}
                      </ThemedText>
                    </View>
                  ) : null}
                  {day.date === today ? (
                    <View pointerEvents="none" accessibilityLabel="Now" style={[styles.nowLine, { top: nowTop, backgroundColor: theme.danger }]}>
                      <View style={[styles.nowDot, { backgroundColor: theme.danger }]} />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>

      <Sheet visible={adding !== null} onClose={() => setAdding(null)} title={adding ? `${dayTitle(adding.date)} · ${clock(adding.start)}–${clock(adding.end)}` : undefined} anchored width={380}>
        <View style={styles.addBody}>
          <ThemedTextInput
            value={text}
            onChangeText={setText}
            placeholder="What's happening? e.g. Call Anna !!"
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void add()}
            accessibilityLabel="New task"
          />
          <ThemedText type="caption" themeColor="textTertiary">
            The AI sorts its list, tags and priority, as for any capture. A date in the text wins over this time.
          </ThemedText>
          <View style={styles.addActions}>
            <Button label="Cancel" variant="ghost" size="sm" onPress={() => setAdding(null)} />
            <Button label="Add task" icon="plus" variant="primary" size="sm" disabled={!text.trim()} onPress={() => void add()} />
          </View>
        </View>
      </Sheet>
      <Sheet visible={editing !== null && editedMeeting !== undefined} onClose={() => setEditing(null)} title="Meeting" anchored width={400}>
        {editing && editedMeeting ? <MeetingEditor key={editing.id} planDate={editing.date} meeting={editedMeeting} onDone={() => setEditing(null)} /> : null}
      </Sheet>
    </View>
  );
}

type PointerLike = { clientX: number; clientY: number; button: number; pointerType: string; target: unknown; preventDefault: () => void };
type WheelLike = { ctrlKey: boolean; metaKey: boolean; deltaY: number; clientY: number; preventDefault: () => void };
type ElementLike = {
  closest: (selector: string) => ElementLike | null;
  getAttribute: (name: string) => string | null;
  getBoundingClientRect: () => { left: number; right: number; top: number };
};
type HTMLElementLike = ElementLike & {
  querySelectorAll: (selector: string) => ArrayLike<ElementLike>;
  addEventListener: (type: string, fn: (e: never) => void, options?: object) => void;
  removeEventListener: (type: string, fn: (e: never) => void) => void;
};

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  wrap: {
    flex: 1,
    gap: Spacing.two,
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 1,
  },
  month: {
    flexShrink: 1,
  },
  week: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.sm,
  },
  weekText: {
    fontSize: 11,
  },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 1,
    maxWidth: '100%',
  },
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  frame: {
    flex: 1,
    borderWidth: 1,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
  },
  headRow: {
    borderBottomWidth: 1,
  },
  gutter: {
    width: GUTTER,
  },
  gutterHead: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: Spacing.two,
  },
  dayHead: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: Spacing.two,
    borderLeftWidth: 1,
  },
  dayNumber: {
    minWidth: 26,
    height: 26,
    paddingHorizontal: 4,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  allDayRow: {
    borderBottomWidth: 1,
    paddingVertical: 3,
  },
  allDayGutter: {
    alignItems: 'center',
    gap: 2,
    paddingTop: 3,
  },
  bar: {
    position: 'absolute',
    height: LANE - 2,
    paddingHorizontal: 2,
  },
  barInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 6,
    borderRadius: 6,
    overflow: 'hidden',
  },
  more: {
    position: 'absolute',
    right: Spacing.two,
    bottom: -2,
    fontSize: 10,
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
    opacity: 0.35,
  },
  hourLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
  },
  halfLine: {
    opacity: 0.4,
    borderStyle: 'dashed',
  },
  block: {
    position: 'absolute',
    paddingLeft: 4,
    paddingRight: 4,
    paddingVertical: 2,
    marginHorizontal: 2,
    borderLeftWidth: 3,
    borderRadius: 6,
    overflow: 'hidden',
  },
  blockRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 4,
  },
  blockCheck: {
    paddingTop: 2,
  },
  blockBody: {
    flex: 1,
    minWidth: 0,
  },
  blockTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: 500,
  },
  blockTime: {
    fontSize: 10,
    fontWeight: 600,
  },
  resize: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 6,
  },
  planned: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderStyle: 'dashed',
  },
  occurrence: {
    borderWidth: 1,
    borderStyle: 'dashed',
    opacity: 0.7,
  },
  ghost: {
    position: 'absolute',
    left: 2,
    right: 2,
    borderWidth: 1.5,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    opacity: 0.9,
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
  addBody: {
    gap: Spacing.two,
  },
  addActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.two,
  },
});
