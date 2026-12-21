import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PICK_MS, showActions, type ToastAction } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { copyText } from '@/lib/copy-text';
import { copyLanguage, rememberCopyLanguage } from '@/lib/device-prefs';
import { canSetDue, promisedDay, type ReadyByLanguage, readyByText, type SharedRange } from '@/lib/ready-by';
import { localDay, type PendingTask } from '@/lib/tasks';

const CODE: Record<ReadyByLanguage, string> = { pl: 'PL', en: 'EN' };
const LANGUAGE: Record<ReadyByLanguage, string> = { pl: 'Polish', en: 'English' };
const SAVE_FAILED = "Couldn't save on this device. Try again.";

/**
 * "Copy PL" and "Copy EN" (S-20, FR-025): puts the ready-by sentence on the clipboard and records
 * its late day as the task's promise. The app never sends it. The toast offers "Set due…" (the
 * owner's own edit) and "Not shared". `again` labels them for a new date that replaces a promise.
 */
export function CopyReadyBy({
  task,
  range,
  again = false,
  onDueSet,
}: {
  task: PendingTask;
  range: SharedRange;
  again?: boolean;
  onDueSet?: (date: string) => void;
}) {
  const theme = useTheme();
  const { shareReadyBy, withdrawShare, update } = useTasks();
  // Read once, so the buttons don't swap places under the owner's finger after a copy.
  const [order] = useState<ReadyByLanguage[]>(() => (copyLanguage() === 'en' ? ['en', 'pl'] : ['pl', 'en']));
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function copy(language: ReadyByLanguage) {
    const text = readyByText(task.title, range, language);
    // Nothing may come before this: iPhone only allows the copy directly in the tap.
    const copied = await copyText(text);
    setError(null);
    setRefused(copied ? null : text);
    if (!copied) return;
    rememberCopyLanguage(language);

    let share: { id: string; created: boolean };
    try {
      share = await shareReadyBy(task.id, range);
    } catch {
      return setError("Copied, but the promise couldn't be saved on this device.");
    }
    const day = promisedDay(range.late);
    const failed = () => showActions(SAVE_FAILED, []);
    const actions: ToastAction[] = [];
    if (canSetDue(task, range.late, localDay(new Date()))) {
      actions.push({
        label: `Set due ${day}`,
        run: () => void update(task.id, { due_date: range.late }).then(() => onDueSet?.(range.late), failed),
      });
    }
    if (share.created) actions.push({ label: 'Not shared', run: () => void withdrawShare(share.id).catch(failed) });
    showActions(`Copied · promised ${day}`, actions, PICK_MS);
  }

  return (
    <View style={styles.box}>
      <View style={styles.row}>
        {order.map((language) => (
          <Pressable
            key={language}
            role="button"
            hitSlop={8}
            accessibilityLabel={`Copy the ${again ? 'new ' : ''}ready-by date of "${task.title}" in ${LANGUAGE[language]}`}
            onPress={() => void copy(language)}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              {again ? 'Copy new date' : 'Copy'} {CODE[language]}
            </ThemedText>
          </Pressable>
        ))}
      </View>
      {refused ? (
        <View role="alert" style={styles.box}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            Couldn’t copy, so no promise was recorded. Select the text instead:
          </ThemedText>
          <ThemedText type="small" selectable>
            {refused}
          </ThemedText>
        </View>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
});
