import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { hhmm, hoursProblem, type SettingFields } from '@/lib/settings';

type Hours = { workStart: string; workEnd: string; bestStart: string; bestEnd: string };

const FIELDS: { key: keyof Hours; field: keyof SettingFields; label: string }[] = [
  { key: 'workStart', field: 'work_start', label: 'Work day starts' },
  { key: 'workEnd', field: 'work_end', label: 'Work day ends' },
  { key: 'bestStart', field: 'best_start', label: 'Best hours start' },
  { key: 'bestEnd', field: 'best_end', label: 'Best hours end' },
];

/**
 * The owner's work day and best hours (S-05), used to plan the day: tasks are placed inside the
 * work day, important-not-urgent ones in the best hours first. Synced to every device.
 */
export function WorkHours() {
  const theme = useTheme();
  const { settings, setHours } = useTasks();
  const [draft, setDraft] = useState<Hours | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (!draft) {
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Working hours: work day ${settings.workStart} to ${settings.workEnd}, best hours ${settings.bestStart} to ${settings.bestEnd}. Edit`}
        onPress={() => {
          setProblem(null);
          setDraft({ workStart: settings.workStart, workEnd: settings.workEnd, bestStart: settings.bestStart, bestEnd: settings.bestEnd });
        }}
        style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="smallBold">Working hours</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Work day {settings.workStart}–{settings.workEnd} · best hours {settings.bestStart}–{settings.bestEnd}
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.accent }}>
          Edit
        </ThemedText>
      </Pressable>
    );
  }

  async function save() {
    if (!draft) return;
    const found = hoursProblem(draft);
    if (found) {
      setProblem(found);
      return;
    }
    const changed: SettingFields = {};
    for (const { key, field } of FIELDS) {
      const value = hhmm(draft[key]) as string;
      if (value !== settings[key]) changed[field] = value;
    }
    if (Object.keys(changed).length > 0) await setHours(changed);
    setDraft(null);
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Working hours</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        The day plan fits tasks into your work day, and important work that isn&apos;t urgent into your best hours first.
      </ThemedText>
      <View style={styles.grid}>
        {FIELDS.map(({ key, label }) => (
          <View key={key} style={styles.field}>
            <ThemedText type="small" themeColor="textSecondary">
              {label}
            </ThemedText>
            <ThemedTextInput
              accessibilityLabel={label}
              value={draft[key]}
              placeholder="08:00"
              inputMode="numeric"
              maxLength={5}
              onChangeText={(text) => setDraft({ ...draft, [key]: text })}
              onSubmitEditing={save}
            />
          </View>
        ))}
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <Pressable role="button" onPress={save}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Save
          </ThemedText>
        </Pressable>
        <Pressable role="button" onPress={() => setDraft(null)}>
          <ThemedText type="small" themeColor="textSecondary">
            Cancel
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  field: {
    flexBasis: '45%',
    flexGrow: 1,
    gap: Spacing.half,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
