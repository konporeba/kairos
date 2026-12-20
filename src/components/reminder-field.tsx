import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  MAX_REMINDERS,
  parseReminderText,
  type Reminder,
  reminderLabel,
  reminderMoments,
  reminderPresets,
  sameReminder,
} from '@/lib/reminders';

function momentText(at: Date, timeZone: string): string {
  return at.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone });
}

/**
 * The task's reminders (S-10), under the due date. Presets depend on whether the task has a due
 * time; up to 3. Each shows when it will fire, in the owner's time zone. Hidden copy explains
 * that a due date comes first.
 */
export function ReminderField({
  reminders,
  dueDate,
  dueTime,
  timeZone,
  onChange,
}: {
  reminders: Reminder[];
  dueDate: string | null;
  dueTime: string | null;
  timeZone: string;
  onChange: (next: Reminder[]) => void;
}) {
  const theme = useTheme();
  const [custom, setCustom] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  if (!dueDate) {
    return (
      <View style={styles.section}>
        <ThemedText type="smallBold">Reminders</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Pick a due date to add reminders.
        </ThemedText>
      </View>
    );
  }
  const hasTime = dueTime !== null;
  const presets = reminderPresets(hasTime);
  // Reminders that are not presets of the current kind (e.g. set before the time changed) stay listed.
  const extra = reminders.filter((r) => !presets.some((p) => sameReminder(p, r)));
  const full = reminders.length >= MAX_REMINDERS;
  const toggle = (r: Reminder) => {
    if (reminders.some((x) => sameReminder(x, r))) onChange(reminders.filter((x) => !sameReminder(x, r)));
    else if (!full) onChange([...reminders, r]);
  };
  const moments = reminderMoments({ dueDate, dueTime, reminders }, timeZone);
  // The owner's own time: "7:30" on the day, or "2 days before at 7:30".
  const addCustom = () => {
    const r = parseReminderText(custom);
    if (!r) return setProblem('Try 7:30, 6pm or "2 days before at 7:30".');
    setProblem(null);
    setCustom('');
    if (!reminders.some((x) => sameReminder(x, r))) onChange([...reminders, r]);
  };

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Reminders</ThemedText>
      <View style={choiceStyles.choices} role="group" accessibilityLabel="Reminders">
        {[...presets, ...extra].map((r) => (
          <Choice
            key={JSON.stringify(r)}
            label={reminderLabel(r, hasTime)}
            selected={reminders.some((x) => sameReminder(x, r))}
            onPress={() => toggle(r)}
          />
        ))}
      </View>
      {!full ? (
        <View style={styles.row}>
          <ThemedTextInput
            value={custom}
            onChangeText={setCustom}
            onSubmitEditing={addCustom}
            placeholder="Own time — e.g. 7:30 or 2 days before at 18:00"
            accessibilityLabel="Reminder at your own time"
            style={styles.input}
          />
          <Pressable role="button" onPress={addCustom} disabled={!custom.trim()}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Add
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      {full ? (
        <ThemedText type="small" themeColor="textSecondary">
          Up to {MAX_REMINDERS} reminders; remove one to pick another.
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        {moments.length === 0 ? 'No reminders.' : `Notifies ${moments.map((m) => momentText(m.at, timeZone)).join(' · ')}`}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  input: {
    flex: 1,
  },
});
