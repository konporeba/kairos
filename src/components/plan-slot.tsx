import { Pressable, StyleSheet, View } from 'react-native';

import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { Slot } from '@/lib/day-plan';
import type { PendingTask } from '@/lib/tasks';

/** One slot of the day plan: its time on the left, then the task (or the meeting block). */
export function PlanSlot({ slot, now, onEditMeeting }: { slot: Slot<PendingTask>; now: Date; onEditMeeting: () => void }) {
  const theme = useTheme();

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
    slot.estimated ? '~30m' : null,
    slot.isNew ? 'New' : null,
  ].filter((n): n is string => n !== null);

  return (
    <View style={styles.row}>
      {time}
      <View style={styles.task}>
        <TaskRow task={slot.task} now={now} />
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
