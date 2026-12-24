import { StyleSheet, View } from 'react-native';

import { Choice } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { addDays } from '@/lib/postponements';
import { formatDay } from '@/lib/tasks';
import { FOLLOW_UP_DAYS } from '@/lib/waiting';

/** What the editor holds for waiting-for: the typed name ('' = not waiting) and the follow-up. */
export type WaitingDraft = { name: string; followUp: string | null; phrase: string };

/**
 * "Waiting for" in the task editor (S-11): who the owner waits on, with names used before
 * suggested, and when to follow up ("In 2 / 3 / 7 days" or a typed date; the default is 3 days,
 * or the due date when sooner). Shows how often the owner has followed up.
 */
export function WaitingField({
  draft,
  onChange,
  people,
  defaultFollowUp,
  phraseDate,
  phraseInvalid,
  count,
  lastOn,
  today,
  now,
}: {
  draft: WaitingDraft;
  onChange: (next: WaitingDraft) => void;
  /** Names used before that match what was typed, most recent first. */
  people: string[];
  /** The follow-up used when none is picked. */
  defaultFollowUp: string;
  /** The typed follow-up date, understood; null when none was typed or it wasn't understood. */
  phraseDate: string | null;
  phraseInvalid: boolean;
  count: number;
  lastOn: string | null;
  today: string;
  now: Date;
}) {
  const theme = useTheme();
  const waiting = draft.name.trim() !== '';
  const followUp = phraseDate ?? draft.followUp ?? defaultFollowUp;
  const suggestions = people.filter((p) => p.toLocaleLowerCase() !== draft.name.trim().toLocaleLowerCase()).slice(0, 5);

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Waiting for</ThemedText>
      <ThemedTextInput
        value={draft.name}
        onChangeText={(name) => onChange({ ...draft, name })}
        placeholder="Someone who owes you this — e.g. Anna"
        accessibilityLabel="Waiting for"
        autoCapitalize="words"
        maxLength={80}
      />
      {suggestions.length > 0 ? (
        <View style={styles.choices} accessibilityLabel="People you waited on before">
          {suggestions.map((person) => (
            <Choice key={person} label={person} selected={false} onPress={() => onChange({ ...draft, name: person })} />
          ))}
        </View>
      ) : null}
      {waiting ? (
        <>
          <View style={styles.choices} role="radiogroup" accessibilityLabel="Follow up">
            {FOLLOW_UP_DAYS.map((days) => {
              const date = addDays(today, days);
              return (
                <Choice
                  key={days}
                  label={`In ${days} days`}
                  selected={!phraseDate && followUp === date}
                  onPress={() => onChange({ ...draft, followUp: date, phrase: '' })}
                />
              );
            })}
            <Choice label="Not waiting" selected={false} onPress={() => onChange({ name: '', followUp: null, phrase: '' })} />
          </View>
          <ThemedTextInput
            value={draft.phrase}
            onChangeText={(phrase) => onChange({ ...draft, phrase })}
            placeholder="Or type a follow-up date — e.g. fri, 5 jan"
            accessibilityLabel="Follow-up date as words"
          />
          {phraseInvalid ? (
            <ThemedText type="small" style={{ color: theme.danger }}>
              Not a date Kairos understands
            </ThemedText>
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            Follow up: {formatDay(followUp, null, now)}
          </ThemedText>
        </>
      ) : null}
      {count > 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Followed up {count}×{lastOn ? `, last ${formatDay(lastOn, null, now)}` : ''}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
