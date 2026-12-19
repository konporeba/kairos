import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { moveToChoices, moveToDate } from '@/lib/postponements';
import { localDay, type PendingTask } from '@/lib/tasks';

/**
 * "Move to…" for a task the nightly roll-over put on today: Tomorrow, Next Monday, or a typed
 * date (tomorrow on). The chosen date is saved as the owner's own and replaces the roll-over, so
 * it stays one postponement (owner decision 2026-12-19). The time of day is kept.
 */
export function MoveTo({ task, onMoved }: { task: PendingTask; onMoved?: (date: string) => void }) {
  const theme = useTheme();
  const { update } = useTasks();
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const now = new Date();
  const today = localDay(now);
  const { tomorrow, nextMonday } = moveToChoices(today);

  async function move(date: string) {
    try {
      await update(task.id, { due_date: date });
      setOpen(false);
      setPhrase('');
      setProblem(null);
      onMoved?.(date);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  function moveTyped() {
    const result = moveToDate(phrase, now, today);
    if ('problem' in result) setProblem(result.problem);
    else void move(result.date);
  }

  const link = (label: string, onPress: () => void, bold = false) => (
    <Pressable key={label} role="button" accessibilityLabel={`${label}: ${task.title}`} onPress={onPress}>
      <ThemedText type={bold ? 'smallBold' : 'small'} style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  if (!open) return link('Move to…', () => setOpen(true));

  return (
    <View style={styles.box}>
      <View style={styles.row}>
        {link(`Tomorrow (${dayLabel(tomorrow)})`, () => void move(tomorrow))}
        {nextMonday !== tomorrow ? link(`Next Monday (${dayLabel(nextMonday)})`, () => void move(nextMonday)) : null}
        <Pressable role="button" onPress={() => (setOpen(false), setProblem(null))}>
          <ThemedText type="small" themeColor="textSecondary">
            Cancel
          </ThemedText>
        </Pressable>
      </View>
      <View style={styles.row}>
        <ThemedTextInput
          value={phrase}
          onChangeText={setPhrase}
          onSubmitEditing={moveTyped}
          placeholder="Or a date — fri, 20 dec, in 3 days"
          accessibilityLabel={`Move "${task.title}" to`}
          style={styles.input}
        />
        {link('Move', moveTyped, true)}
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  input: {
    flex: 1,
    minWidth: 160,
    paddingVertical: Spacing.one,
  },
});
