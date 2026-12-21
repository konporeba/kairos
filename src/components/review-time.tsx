import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type SettingFields, typedTime } from '@/lib/settings';

/** ISO weekday (1 = Monday) → its name; `plural` for "Sundays at 18:00". */
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function weekdayName(isoDay: number, plural = false): string {
  const name = DAYS[(isoDay - 1 + 7) % 7] ?? 'Sunday';
  return plural ? `${name}s` : name;
}

/**
 * When the weekly summary is made and its push arrives (S-27), in the owner's time zone; synced
 * to every device. Moving it to a day already past this week makes that week's summary at once.
 */
export function ReviewTime() {
  const theme = useTheme();
  const { settings, setHours } = useTasks();
  const [draft, setDraft] = useState<{ day: number; time: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const when = `${weekdayName(settings.reviewDay, true)} at ${settings.reviewTime}`;

  if (draft === null) {
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Weekly review, ${when}. Edit`}
        onPress={() => {
          setProblem(null);
          setDraft({ day: settings.reviewDay, time: settings.reviewTime });
        }}
        style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="smallBold">Weekly review</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {when}
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.accent }}>
          Edit
        </ThemedText>
      </Pressable>
    );
  }

  async function save() {
    if (!draft) return;
    const time = typedTime(draft.time);
    if (!time) return setProblem('Type a time, e.g. 18:00.');
    const fields: SettingFields = {};
    if (draft.day !== settings.reviewDay) fields.review_day = draft.day;
    if (time !== settings.reviewTime) fields.review_time = time;
    try {
      if (Object.keys(fields).length > 0) await setHours(fields);
      setDraft(null);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Weekly review</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        The week&apos;s summary is ready, and you get a push, on this day at this time.
      </ThemedText>
      <View role="radiogroup" aria-label="Weekly review day" style={choiceStyles.choices}>
        {DAYS.map((name, i) => (
          <Choice key={name} label={name.slice(0, 3)} selected={draft.day === i + 1} onPress={() => setDraft({ ...draft, day: i + 1 })} />
        ))}
      </View>
      <TimeInput
        value={draft.time}
        onChangeText={(time) => setDraft({ ...draft, time })}
        accessibilityLabel="Weekly review at"
        placeholder="18:00"
      />
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <Pressable role="button" onPress={() => void save()}>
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
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
