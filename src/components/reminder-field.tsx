import { StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  MAX_REMINDERS,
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
});
