import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { showActions, showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { TaskGroup } from '@/components/task-group';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { Pill } from '@/components/pill';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useWeekPlan } from '@/hooks/use-week-plan';
import { dayLabel } from '@/lib/calendar-import';
import { formatMinutes } from '@/lib/overload';
import type { PendingTask } from '@/lib/tasks';
import { shortMinutes } from '@/lib/time-entries';
import { needsWeekApproval, shortDay, type WeekDay, type WeekDraft, type WeekTaskSlot } from '@/lib/week-plan';
import type { WeekPlanFields } from '@/lib/week-plans';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The Week plan screen's content (S-09, FR-022): the next 7 days, each with its tasks in preview
 * time order and a one-line reason; then what doesn't fit and what was left out. The owner moves
 * a proposed task to another day or leaves it out (a draft, kept until the screen closes), and
 * Approve writes each proposed task's start date as the owner's change, with Undo. A task that
 * already has its day changes day at once. `onApproved` runs after an approval that saved fully
 * (not after a failure part-way, nor on Undo): the weekly review finishes on it (S-27).
 */
export function WeekPlanView({ now, onApproved }: { now: Date; onApproved?: () => void }) {
  const theme = useTheme();
  const { weekPlan: stored, update, saveWeekPlan, currentTask } = useTasks();
  const [draft, setDraft] = useState<WeekDraft>({});
  const [showLeftOut, setShowLeftOut] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // An approval in progress: the button is disabled and a second tap is ignored (the ref guards
  // taps that arrive before the re-render).
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const plan = useWeekPlan(now, draft);
  const workDays = plan.days.filter((d) => d.workDay).map((d) => d.date);
  const otherDays = plan.days.filter((d) => !d.workDay).map((d) => d.date);
  const dayChoices = [...workDays, ...otherDays];
  const drafted = Object.keys(draft).length > 0;
  const canApprove = !saving && (drafted || needsWeekApproval(plan, stored));
  // Left-out tasks shown here that the last approval left out (Add back must override it).
  const storedOut = new Set(stored?.approvedAt ? stored.leftOut : []);

  const setChoice = (taskId: string, choice: WeekDraft[string] | null) =>
    setDraft((d) => {
      const next = { ...d };
      if (choice === null) delete next[taskId];
      else next[taskId] = choice;
      return next;
    });

  async function approve() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await approveOnce();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function approveOnce() {
    const proposals = plan.proposals;
    const before: WeekPlanFields = {
      first_day: stored?.firstDay ?? null,
      approved_at: stored?.approvedAt ?? null,
      task_ids: stored?.taskIds ?? [],
      left_out: stored?.leftOut ?? [],
    };
    // What was actually written, so Undo reverses exactly that, even after a failure part-way.
    const written: { taskId: string; day: string }[] = [];
    let saved = false;
    const undo = () => {
      void (async () => {
        try {
          for (const p of written) {
            // Leave a task whose day the owner changed since (during the toast) as it is.
            if (currentTask(p.taskId)?.startDate !== p.day) continue;
            await update(p.taskId, { start_date: null });
          }
          if (saved) await saveWeekPlan(before);
        } catch {
          showActions("Couldn't undo everything on this device. Check the planned days.", []);
        }
      })();
    };
    try {
      for (const p of proposals) {
        await update(p.taskId, { start_date: p.day });
        written.push(p);
      }
      await saveWeekPlan({
        first_day: plan.days[0].date,
        approved_at: new Date().toISOString(),
        task_ids: plan.candidateIds,
        left_out: plan.leftOut.map((t) => t.id),
      });
      saved = true;
    } catch {
      if (written.length === 0) {
        setProblem("Couldn't save on this device. Try again.");
        return;
      }
      setProblem(`${plural(written.length, 'task was', 'tasks were')} planned before saving failed. Undo, or approve again.`);
      showUndo(`Planned ${plural(written.length, 'task')}, then saving failed`, undo);
      return;
    }
    setProblem(null);
    setDraft({});
    const days = new Set(proposals.map((p) => p.day)).size;
    const message =
      proposals.length > 0
        ? `Planned ${plural(proposals.length, 'task')} over ${plural(days, 'day')}`
        : 'Week plan approved';
    showUndo(message, undo);
    onApproved?.();
  }

  async function moveKept(task: PendingTask, day: string) {
    const previous = task.startDate;
    if (previous === day) return;
    try {
      await update(task.id, { start_date: day });
    } catch {
      setProblem("Couldn't save on this device. Try again.");
      return;
    }
    showUndo(`Moved to ${shortDay(day)}`, () => void update(task.id, { start_date: previous }));
  }

  const link = (label: string, onPress: () => void, a11y?: string) => (
    <Button label={label} size="sm" variant="ghost" key={label} accessibilityLabel={a11y ?? label} onPress={onPress} />
  );

  return (
    <View style={styles.wrap}>
      <View style={styles.approveRow}>
        <Button
          label={stored?.approvedAt ? 'Approve again' : 'Approve plan'}
          icon="check"
          variant="primary"
          disabled={!canApprove}
          accessibilityHint="Sets each planned task's start day; times re-flow each morning"
          onPress={() => void approve()}
        />
        <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
          {saving
            ? 'Saving…'
            : canApprove
            ? `${plural(plan.proposals.length, 'task')} to plan${plan.newTaskIds.length > 0 && stored?.approvedAt ? ` · ${plan.newTaskIds.length} new` : ''}`
            : '✓ Week plan approved'}
        </ThemedText>
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}

      {plan.days.map((day) => (
        <DaySection
          key={day.date}
          day={day}
          now={now}
          dayChoices={dayChoices}
          onChoose={(task, choice) => setChoice(task.id, choice)}
          onMoveKept={(task, d) => void moveKept(task, d)}
          draft={draft}
        />
      ))}

      {plan.doesntFit.length > 0 ? (
        <View style={styles.section}>
          <ThemedText type="smallBold">Doesn&apos;t fit this week</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Due in the next 7 days, but no free gap is long enough before the deadline. Open one to shorten, split or move it.
          </ThemedText>
          {plan.doesntFit.length > 0 ? (
            <TaskGroup>
              {plan.doesntFit.map((task) => (
                <TaskRow key={task.id} task={task} now={now} />
              ))}
            </TaskGroup>
          ) : null}
        </View>
      ) : null}

      {plan.leftOut.length > 0 ? (
        <View style={styles.section}>
          <Pressable
            role="button"
            accessibilityState={{ expanded: showLeftOut }}
            onPress={() => setShowLeftOut((v) => !v)}>
            <ThemedText type="smallBold">
              {showLeftOut ? '▾' : '▸'} Left out ({plan.leftOut.length})
            </ThemedText>
          </Pressable>
          {showLeftOut
            ? plan.leftOut.map((task) => (
                <View key={task.id}>
                  <TaskRow task={task} now={now} />
                  <View style={styles.actions}>
                    {link(
                      'Add back',
                      () => setChoice(task.id, storedOut.has(task.id) ? 'in' : null),
                      `Add back: ${task.title}`,
                    )}
                  </View>
                </View>
              ))
            : null}
        </View>
      ) : null}
    </View>
  );
}

function DaySection({
  day,
  now,
  dayChoices,
  draft,
  onChoose,
  onMoveKept,
}: {
  day: WeekDay<PendingTask>;
  now: Date;
  dayChoices: string[];
  draft: WeekDraft;
  onChoose: (task: PendingTask, choice: WeekDraft[string] | null) => void;
  onMoveKept: (task: PendingTask, day: string) => void;
}) {
  const theme = useTheme();
  const status =
    day.overMinutes > 0
      ? `Over by ${formatMinutes(day.overMinutes)}`
      : day.workDay
        ? `${formatMinutes(day.freeMinutes)} free`
        : 'Not a work day';
  const empty = day.slots.length === 0 && day.unslotted.length === 0;

  const rows = [
    ...day.slots.map((slot) =>
      slot.kind === 'meeting' ? (
        <View key={slot.meeting.id} style={[styles.slot, { borderTopColor: theme.border }]}>
          <View style={[styles.meetingMark, { backgroundColor: theme.q2Soft }]}>
            <Icon name="users" size={14} color="q2" />
          </View>
          <ThemedText type="small" themeColor="textSecondary" style={styles.grow} numberOfLines={1}>
            {slot.meeting.title || 'Meeting'} · busy
          </ThemedText>
          <ThemedText type="mono" themeColor="textSecondary">
            {slot.start}–{slot.end}
          </ThemedText>
        </View>
      ) : (
        <TaskSlotView
          key={slot.task.id}
          slot={slot}
          date={day.date}
          now={now}
          dayChoices={dayChoices}
          drafted={slot.task.id in draft}
          onChoose={onChoose}
          onMoveKept={onMoveKept}
        />
      ),
    ),
    ...day.unslotted.map((slot) => (
      <TaskSlotView
        key={slot.task.id}
        slot={slot}
        date={day.date}
        now={now}
        dayChoices={dayChoices}
        drafted={slot.task.id in draft}
        onChoose={onChoose}
        onMoveKept={onMoveKept}
      />
    )),
  ];

  return (
    <Card padded={false} style={styles.section}>
      <View style={styles.dayHead}>
        <View style={[styles.dayIcon, { backgroundColor: day.workDay ? theme.accentSoft : theme.backgroundSelected }]}>
          <Icon name={day.workDay ? 'calendar' : 'coffee'} size={16} color={day.workDay ? 'accent' : 'textSecondary'} />
        </View>
        <ThemedText type="headline" style={styles.grow}>
          {dayLabel(day.date)}
        </ThemedText>
        <Pill label={status} tone={day.overMinutes > 0 ? 'warning' : 'neutral'} icon={day.overMinutes > 0 ? 'alert' : day.workDay ? 'clock' : undefined} />
      </View>
      {empty ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.nothing}>
          Nothing planned
        </ThemedText>
      ) : null}
      {rows}
    </Card>
  );
}

function TaskSlotView({
  slot,
  date,
  now,
  dayChoices,
  drafted,
  onChoose,
  onMoveKept,
}: {
  slot: WeekTaskSlot<PendingTask>;
  date: string;
  now: Date;
  dayChoices: string[];
  drafted: boolean;
  onChoose: (task: PendingTask, choice: WeekDraft[string] | null) => void;
  onMoveKept: (task: PendingTask, day: string) => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const task = slot.task;
  const draftable = slot.kind === 'proposed' || slot.kind === 'moved';
  const movable = draftable || (slot.kind === 'kept' && !slot.fixed);
  const time = slot.start ? `~${slot.start}–${slot.end}` : 'No gap';
  const notes = [slot.reason, slot.estimated ? `~${shortMinutes(slot.minutes)}` : null, slot.isNew ? 'New' : null].filter(Boolean).join(' · ');

  const choose = (day: string) => {
    setOpen(false);
    if (draftable) onChoose(task, day);
    else onMoveKept(task, day);
  };

  return (
    <View style={[styles.taskBlock, { borderTopColor: theme.border }]}>
      <TaskRow task={task} now={now} bare />
      <View style={styles.meta}>
        <Pill
          label={time}
          icon={slot.start ? 'clock' : 'alert'}
          tone={slot.start ? 'accent' : 'warning'}
          accessibilityLabel={slot.start ? `planned ${slot.start} to ${slot.end}, time not fixed` : 'no free gap that day'}
        />
        <ThemedText type="small" themeColor="textSecondary" style={styles.grow} numberOfLines={2}>
          {notes}
        </ThemedText>
        {movable ? (
          <Button
            label={draftable ? 'Change' : 'Move to…'}
            icon="calendar"
            size="sm"
            variant="ghost"
            accessibilityLabel={`${draftable ? 'Change' : 'Move'} day: ${task.title}`}
            onPress={() => setOpen((v) => !v)}
          />
        ) : null}
      </View>
      {open ? (
        <View style={styles.picker}>
          <View role="radiogroup" aria-label={`Day for ${task.title}`} style={choiceStyles.choices}>
            {dayChoices.map((d) => (
              <Choice
                key={d}
                label={task.dueDate && d > task.dueDate ? `${shortDay(d)} · after due` : shortDay(d)}
                selected={d === date}
                onPress={() => choose(d)}
              />
            ))}
          </View>
          {draftable ? (
            <View style={styles.actions}>
              <Button label="Leave out" size="sm" variant="ghost" icon="x" accessibilityLabel={`Leave out: ${task.title}`} onPress={() => (setOpen(false), onChoose(task, 'out'))} />
              {drafted ? (
                <Button label="Let the plan choose" size="sm" variant="ghost" accessibilityLabel={`Let the plan choose: ${task.title}`} onPress={() => (setOpen(false), onChoose(task, null))} />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  approveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  approve: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  section: {
    overflow: 'hidden',
    gap: 0,
    marginTop: Spacing.three,
  },
  dayHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
  },
  dayIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nothing: {
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.three,
  },
  slot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderTopWidth: 1,
  },
  meetingMark: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskBlock: {
    paddingHorizontal: Spacing.three - 2,
    paddingBottom: Spacing.two + 2,
    borderTopWidth: 1,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: Spacing.five + 2,
  },
  picker: {
    gap: Spacing.two,
    paddingLeft: Spacing.five,
    paddingTop: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
    paddingLeft: Spacing.five,
  },
  grow: {
    flex: 1,
  },
});
