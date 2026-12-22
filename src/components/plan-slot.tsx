import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { RolloverNote } from '@/components/rollover-note';
import { StuckNote } from '@/components/stuck-note';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { Slot } from '@/lib/day-plan';
import { typedTime } from '@/lib/settings';
import type { PendingTask } from '@/lib/tasks';
import { shortMinutes } from '@/lib/time-entries';

export type SlotActions = {
  /** Undefined when the task can't move that way. */
  moveUp?: () => void;
  moveDown?: () => void;
  pin: (at: string) => void;
  /** Why a pin at this time would not hold (outside the work day, already over), or null. */
  pinProblem: (at: string) => string | null;
  unpin: () => void;
};

/**
 * One slot of the day plan: its time on the left, then the task (or the meeting block). A task's
 * "⋯" opens Move up / Move down / Pin time / Unpin.
 */
export function PlanSlot({
  slot,
  now,
  onEditMeeting,
  actions,
}: {
  slot: Slot<PendingTask>;
  now: Date;
  onEditMeeting: () => void;
  actions?: SlotActions;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [pinAt, setPinAt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const time = (
    <View style={styles.time}>
      <ThemedText type="smallBold">{slot.start}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {slot.end}
      </ThemedText>
    </View>
  );

  if (slot.kind === 'meeting') {
    const m = slot.meeting;
    return (
      <View style={styles.row}>
        {time}
        <Pressable
          role="button"
          accessibilityLabel={`Meeting${m.title ? ` ${m.title}` : ''}, ${slot.start} to ${slot.end}. Edit`}
          onPress={onEditMeeting}
          style={[styles.meeting, { backgroundColor: theme.backgroundSelected }]}>
          <ThemedText type="smallBold">{m.title || 'Meeting'}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Busy{m.source === 'screenshot' ? ' · from screenshot' : ''}
          </ThemedText>
        </Pressable>
      </View>
    );
  }

  const notes = [
    slot.fixed ? 'At its start time' : null,
    slot.pinned ? 'Pinned' : null,
    slot.fill ? 'Fills free best hours' : null,
    slot.estimated ? `~${shortMinutes(slot.minutes)}` : null,
    slot.isNew ? 'New' : null,
  ].filter((n): n is string => n !== null);

  const title = slot.task.title;
  const close = () => {
    setOpen(false);
    setPinAt(null);
    setProblem(null);
  };
  const link = (label: string, onPress: () => void, hint?: string) => (
    <Pressable
      key={label}
      role="button"
      accessibilityLabel={`${label}: ${title}`}
      accessibilityHint={hint}
      onPress={onPress}>
      <ThemedText type="small" style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.row}>
      {time}
      <View style={styles.task}>
        <View style={styles.taskLine}>
          <View style={styles.task}>
            <TaskRow task={slot.task} now={now} />
            <RolloverNote task={slot.task} now={now} />
            <StuckNote task={slot.task} />
          </View>
          {actions && !slot.fixed && !slot.fill ? (
            <Pressable
              role="button"
              accessibilityLabel={`Adjust "${title}" in the plan`}
              accessibilityState={{ expanded: open }}
              hitSlop={8}
              onPress={() => (open ? close() : setOpen(true))}
              style={styles.more}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                ⋯
              </ThemedText>
            </Pressable>
          ) : null}
        </View>
        {open && actions ? (
          <View style={styles.actions}>
            {pinAt === null ? (
              <>
                {actions.moveUp ? link('Move up', () => (actions.moveUp?.(), close())) : null}
                {actions.moveDown ? link('Move down', () => (actions.moveDown?.(), close())) : null}
                {slot.pinned
                  ? link('Unpin', () => (actions.unpin(), close()))
                  : link('Pin time', () => setPinAt(''), 'Keeps it at a time you choose')}
              </>
            ) : (
              <>
                <TimeInput
                  accessibilityLabel={`Pin "${title}" at`}
                  value={pinAt}
                  autoFocus
                  placeholder={slot.start}
                  onChangeText={setPinAt}
                  onSubmitEditing={() => savePin()}
                  style={styles.pinInput}
                />
                {link('Pin', savePin)}
                {link('Cancel', close)}
              </>
            )}
            {problem ? (
              <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
                {problem}
              </ThemedText>
            ) : null}
          </View>
        ) : null}
        {notes.length > 0 || slot.conflict ? (
          <View style={styles.notes}>
            {slot.conflict ? (
              <ThemedText type="small" style={{ color: theme.accent }}>
                Clashes with another item
              </ThemedText>
            ) : null}
            {notes.map((n) => (
              <ThemedText key={n} type="small" themeColor="textSecondary">
                {n}
              </ThemedText>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );

  function savePin() {
    const at = typedTime(pinAt === '' ? slot.start : pinAt);
    if (!at) {
      setProblem('Use a time like 15:00.');
      return;
    }
    const why = actions?.pinProblem(at);
    if (why) {
      setProblem(why);
      return;
    }
    actions?.pin(at);
    close();
  }
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: Spacing.two,
    alignItems: 'flex-start',
  },
  time: {
    width: 48,
    paddingTop: Spacing.two,
  },
  task: {
    flex: 1,
  },
  taskLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  more: {
    paddingHorizontal: Spacing.two,
    paddingTop: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.two,
  },
  pinInput: {
    width: 80,
    paddingVertical: Spacing.one,
  },
  notes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.two,
  },
  meeting: {
    flex: 1,
    gap: Spacing.half,
    padding: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    marginVertical: Spacing.one,
  },
});
