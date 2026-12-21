import { StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { parseCapture } from '@/lib/capture-parser';
import { formatDay } from '@/lib/tasks';

/** A date picked from quick choices or typed as words, plus an optional time. */
export type DateDraft = { date: string | null; phrase: string; time: string };

/** What a draft says: the typed words win over the picked day. */
export function resolveDate(draft: DateDraft, now: Date) {
  const phrase = draft.phrase.trim() ? parseCapture(draft.phrase, now, ['time', 'priority']) : null;
  const phraseDate = phrase?.dueDate ?? null;
  const parsedTime = draft.time.trim() ? parseCapture(draft.time, now, ['date', 'priority']).dueTime : null;
  const date = phraseDate ?? draft.date;
  return {
    phraseDate,
    date,
    time: date ? parsedTime : null,
    timeWithoutDate: parsedTime !== null && !date,
    phraseInvalid: draft.phrase.trim() !== '' && phraseDate === null,
    timeInvalid: draft.time.trim() !== '' && parsedTime === null,
  };
}

/** A date as quick choices or typed words, with an optional time. */
export function DateFields({
  label,
  draft,
  onChange,
  now,
  withTime = true,
}: {
  label: string;
  draft: DateDraft;
  onChange: (next: DateDraft) => void;
  now: Date;
  /** False for a day without a time, such as a deadline. */
  withTime?: boolean;
}) {
  const theme = useTheme();
  const quick = {
    Today: parseCapture('today', now).dueDate,
    Tomorrow: parseCapture('tomorrow', now).dueDate,
    'Next week': parseCapture('next week', now).dueDate,
  };
  const resolved = resolveDate(draft, now);
  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">{label}</ThemedText>
      <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel={label}>
        {(Object.keys(quick) as (keyof typeof quick)[]).map((name) => (
          <Choice
            key={name}
            label={name}
            selected={!resolved.phraseDate && draft.date === quick[name]}
            onPress={() => onChange({ ...draft, date: quick[name], phrase: '' })}
          />
        ))}
        <Choice
          label="None"
          selected={!resolved.phraseDate && draft.date === null}
          onPress={() => onChange({ ...draft, date: null, phrase: '' })}
        />
      </View>
      <ThemedTextInput
        value={draft.phrase}
        onChangeText={(phrase) => onChange({ ...draft, phrase })}
        placeholder="Or type a date — e.g. fri, 20 dec, in 3 days"
        accessibilityLabel={`${label} as words`}
      />
      {withTime ? (
        <ThemedTextInput
          value={draft.time}
          onChangeText={(time) => onChange({ ...draft, time })}
          placeholder="Time (optional) — e.g. 15:00 or 3pm"
          accessibilityLabel={`${label} time`}
          autoCapitalize="none"
        />
      ) : null}
      {resolved.timeInvalid ? (
        <ThemedText type="small" style={{ color: theme.accent }}>
          Not a time Kairos understands
        </ThemedText>
      ) : resolved.timeWithoutDate ? (
        <ThemedText type="small" themeColor="textSecondary">
          A time needs a date; pick one above.
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        {label}: {resolved.date ? formatDay(resolved.date, resolved.time, now) : 'no date'}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
});
