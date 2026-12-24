import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { TimeInput } from '@/components/time-input';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type Habit, MAX_TARGET, type ScheduleShape, scheduleOn } from '@/lib/habits';
import { typedTime } from '@/lib/settings';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type Kind = 'daily' | 'weekdays' | 'weekly';

function initialShape(habit: Habit | null, today: string): { kind: Kind; days: number[]; perWeek: number } {
  const entry = habit ? scheduleOn(habit, today) : null;
  // A paused habit edits the schedule it would come back with.
  const shape: ScheduleShape | null = entry?.kind === 'paused' ? (entry.resume ?? null) : entry;
  if (shape?.kind === 'weekdays') return { kind: 'weekdays', days: shape.days ?? [1, 3, 5], perWeek: 3 };
  if (shape?.kind === 'weekly') return { kind: 'weekly', days: [1, 3, 5], perWeek: shape.per_week ?? 3 };
  return { kind: 'daily', days: [1, 3, 5], perWeek: 3 };
}

/**
 * Creates or edits a habit (S-24): name, schedule (daily, chosen weekdays or N× a week), a daily
 * target and an optional reminder time. A schedule or target change applies from today. An edit sends only
 * what changed here, so a change synced in meanwhile is kept.
 */
export function HabitForm({ habit, today, onDone }: { habit: Habit | null; today: string; onDone: (id: string | null) => void }) {
  const theme = useTheme();
  const { createHabit, updateHabit, setHabitSchedule } = useTasks();
  const [initial] = useState(() => ({
    name: habit?.name ?? '',
    target: habit?.target ?? 1,
    reminder: habit?.reminderTime ?? '',
    ...initialShape(habit, today),
  }));
  const [name, setName] = useState(initial.name);
  const [kind, setKind] = useState<Kind>(initial.kind);
  const [days, setDays] = useState<number[]>(initial.days);
  const [perWeek, setPerWeek] = useState(initial.perWeek);
  const [target, setTarget] = useState(String(initial.target));
  const [reminder, setReminder] = useState(initial.reminder);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const paused = habit ? scheduleOn(habit, today)?.kind === 'paused' : false;

  const toggleDay = (d: number) => setDays((ds) => (ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d].sort((a, b) => a - b)));

  async function save() {
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) return setError('A habit needs a name.');
    if (kind === 'weekdays' && days.length === 0) return setError('Pick at least one day.');
    const n = Number(target);
    if (!Number.isInteger(n) || n < 1 || n > MAX_TARGET) return setError(`The daily target is a whole number from 1 to ${MAX_TARGET}.`);
    const time = reminder.trim() ? typedTime(reminder) : null;
    if (reminder.trim() && !time) return setError('The reminder time is not a time, e.g. 21:00.');
    const shape: ScheduleShape = kind === 'weekdays' ? { kind, days } : kind === 'weekly' ? { kind, per_week: perWeek } : { kind };
    setSaving(true);
    try {
      if (!habit) {
        const id = await createHabit({ name: trimmed, schedule: shape, target: n, reminderTime: time });
        onDone(id);
        return;
      }
      const fields = {
        ...(trimmed !== initial.name ? { name: trimmed } : {}),
        ...(n !== initial.target ? { target: n } : {}),
        ...((time ?? '') !== initial.reminder ? { reminder_time: time } : {}),
      };
      if (Object.keys(fields).length > 0) await updateHabit(habit.id, fields);
      const shapeChanged = kind !== initial.kind || (kind === 'weekdays' && days.join() !== initial.days.join()) || (kind === 'weekly' && perWeek !== initial.perWeek);
      if (shapeChanged && !paused) await setHabitSchedule(habit.id, shape);
      onDone(habit.id);
    } catch {
      setError("Couldn't save on this device. Try again.");
      setSaving(false);
    }
  }

  return (
    <Card style={styles.form}>
      <ThemedTextInput
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void save()}
        placeholder="Habit — e.g. Read 20 minutes"
        accessibilityLabel="Habit name"
        maxLength={80}
        autoFocus={!habit}
      />

      {paused ? (
        <ThemedText type="small" themeColor="textSecondary">
          Archived. Bring it back to change its schedule.
        </ThemedText>
      ) : (
        <>
        <ThemedText type="smallBold">How often</ThemedText>
        <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="How often">
          <Choice label="Daily" selected={kind === 'daily'} onPress={() => setKind('daily')} />
          <Choice label="On chosen days" selected={kind === 'weekdays'} onPress={() => setKind('weekdays')} />
          <Choice label="Times a week" selected={kind === 'weekly'} onPress={() => setKind('weekly')} />
        </View>
        {kind === 'weekdays' ? (
          <View style={choiceStyles.choices} accessibilityLabel="Days">
            {DAY_NAMES.map((label, i) => (
              <Choice key={label} label={label} selected={days.includes(i + 1)} onPress={() => toggleDay(i + 1)} />
            ))}
          </View>
        ) : null}
        {kind === 'weekly' ? (
          <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Times a week">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <Choice key={n} label={`${n}×`} selected={perWeek === n} onPress={() => setPerWeek(n)} />
            ))}
          </View>
        ) : null}
        {habit ? (
          <ThemedText type="small" themeColor="textSecondary">
            Changes apply from today; past days keep their schedule.
          </ThemedText>
        ) : null}
        </>
      )}

      <ThemedText type="smallBold">Check-ins a day</ThemedText>
      <ThemedTextInput
        value={target}
        onChangeText={setTarget}
        inputMode="numeric"
        maxLength={2}
        accessibilityLabel="Check-ins a day"
        accessibilityHint="1 is a single tap; more counts up, e.g. 8 glasses of water"
        style={styles.short}
      />
      {habit ? (
        <ThemedText type="small" themeColor="textSecondary">
          A new number applies from today; past days keep theirs.
        </ThemedText>
      ) : null}

      <ThemedText type="smallBold">Reminder</ThemedText>
      <TimeInput
        value={reminder}
        onChangeText={setReminder}
        placeholder="e.g. 21:00"
        accessibilityLabel="Reminder time"
        accessibilityHint="A push on due days, only while the habit is not done yet"
        style={styles.short}
      />

      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        <Button label={habit ? 'Save' : 'Create'} icon="check" size="sm" variant="primary" onPress={() => void save()} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={() => onDone(null)} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: Spacing.two,
  },
  short: {
    maxWidth: 160,
  },
});
