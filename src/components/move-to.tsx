import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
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

  if (!open) {
    return (
      <Button label="Move to…" icon="redo" size="sm" variant="secondary" accessibilityLabel={`Move to…: ${task.title}`} onPress={() => setOpen(true)} />
    );
  }

  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Button
          label={`Tomorrow · ${dayLabel(tomorrow)}`}
          size="sm"
          variant="soft"
          accessibilityLabel={`Tomorrow (${dayLabel(tomorrow)}): ${task.title}`}
          onPress={() => void move(tomorrow)}
        />
        {nextMonday !== tomorrow ? (
          <Button
            label={`Next Monday · ${dayLabel(nextMonday)}`}
            size="sm"
            variant="soft"
            accessibilityLabel={`Next Monday (${dayLabel(nextMonday)}): ${task.title}`}
            onPress={() => void move(nextMonday)}
          />
        ) : null}
        <Button label="Cancel" size="sm" variant="ghost" onPress={() => (setOpen(false), setProblem(null))} />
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
        <Button label="Move" size="sm" variant="primary" accessibilityLabel={`Move: ${task.title}`} onPress={moveTyped} />
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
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
    gap: Spacing.two,
  },
  input: {
    flex: 1,
    minWidth: 160,
    paddingVertical: Spacing.two,
  },
});
