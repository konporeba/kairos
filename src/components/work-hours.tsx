import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { hoursProblem, type SettingFields, typedTime, weekdayName, workDaysLabel } from '@/lib/settings';

type Hours = { workStart: string; workEnd: string; bestStart: string; bestEnd: string };
type Draft = Hours & { workDays: number[] };

const FIELDS: { key: keyof Hours; field: 'work_start' | 'work_end' | 'best_start' | 'best_end'; label: string }[] = [
  { key: 'workStart', field: 'work_start', label: 'Work day starts' },
  { key: 'workEnd', field: 'work_end', label: 'Work day ends' },
  { key: 'bestStart', field: 'best_start', label: 'Best hours start' },
  { key: 'bestEnd', field: 'best_end', label: 'Best hours end' },
];

/**
 * The owner's work day and best hours (S-05), used to plan the day: tasks are placed inside the
 * work day, important-not-urgent ones in the best hours first. Work days (S-07) are the weekdays
 * the 7-day overload check counts as working time. Synced to every device.
 */
export function WorkHours() {
  const theme = useTheme();
  const { settings, setHours } = useTasks();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (!draft) {
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Working hours: work day ${settings.workStart} to ${settings.workEnd}, best hours ${settings.bestStart} to ${settings.bestEnd}, work days ${workDaysLabel(settings.workDays)}. Edit`}
        onPress={() => {
          setProblem(null);
          setDraft({ workStart: settings.workStart, workEnd: settings.workEnd, bestStart: settings.bestStart, bestEnd: settings.bestEnd, workDays: settings.workDays });
        }}
        style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="smallBold">Working hours</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Work day {settings.workStart}–{settings.workEnd} · best hours {settings.bestStart}–{settings.bestEnd} · {workDaysLabel(settings.workDays)}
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
      const value = typedTime(draft[key]) as string;
      if (value !== settings[key]) changed[field] = value;
    }
    if (draft.workDays.join() !== settings.workDays.join()) changed.work_days = draft.workDays;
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
            <TimeInput
              accessibilityLabel={label}
              value={draft[key]}
              placeholder="08:00"
              onChangeText={(text) => setDraft({ ...draft, [key]: text })}
              onSubmitEditing={save}
            />
          </View>
        ))}
      </View>
      <View style={styles.days} role="group" accessibilityLabel="Work days">
        {[1, 2, 3, 4, 5, 6, 7].map((d) => {
          const on = draft.workDays.includes(d);
          const only = on && draft.workDays.length === 1;
          return (
            <Pressable
              key={d}
              role="checkbox"
              aria-checked={on}
              accessibilityLabel={`${weekdayName(d)} is a work day`}
              accessibilityHint={only ? 'At least one work day stays on' : undefined}
              onPress={() =>
                only
                  ? undefined
                  : setDraft({ ...draft, workDays: on ? draft.workDays.filter((x) => x !== d) : [...draft.workDays, d].sort((a, b) => a - b) })
              }
              style={[styles.day, { borderColor: on ? theme.accent : theme.backgroundSelected, backgroundColor: on ? theme.accent : 'transparent' }]}>
              <ThemedText type="small" style={{ color: on ? theme.onAccent : theme.textSecondary }}>
                {weekdayName(d)}
              </ThemedText>
            </Pressable>
          );
        })}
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
  days: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  day: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: 999,
    borderWidth: 1,
  },
});
