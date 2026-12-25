import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { RowChevron, settingStyles } from '@/components/settings-group';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { waitingForOwner } from '@/lib/owner-names';
import { ownerNamesProblem, parseOwnerNames } from '@/lib/settings';

const WHY = 'Meeting notes name you this way. An action item for one of these names becomes your task, never "Waiting for".';

/**
 * The owner's names in meetings (round three): how Wispr Flow's notes may write them ("Konrad
 * Poreba", "Konrad P."), synced to every device and read by the meeting-notes job. Below it,
 * open tasks still waiting for one of these names (made before Kairos knew them) can be made
 * the owner's own in one tap, with Undo.
 */
export function OwnerNames() {
  const theme = useTheme();
  const { settings, setHours, tasks, update } = useTasks();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const names = settings.ownerNames;
  const mine = useMemo(() => waitingForOwner(tasks, names), [tasks, names]);
  const summary = names.length > 0 ? names.join(', ') : 'Not set: tasks for you may land in Waiting for';

  async function save() {
    if (draft === null) return;
    const wrong = ownerNamesProblem(draft);
    if (wrong) return setProblem(wrong);
    const next = parseOwnerNames(draft);
    try {
      if (next.join('\n') !== names.join('\n')) await setHours({ owner_names: next });
      setDraft(null);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  async function makeMine() {
    const before = mine.map((t) => ({ id: t.id, waitingFor: t.waitingFor, followUpOn: t.followUpOn }));
    for (const t of before) await update(t.id, { waiting_for: null, follow_up_on: null });
    showUndo(`Made ${before.length} ${before.length === 1 ? 'task' : 'tasks'} yours`, () => {
      void (async () => {
        for (const t of before) await update(t.id, { waiting_for: t.waitingFor, follow_up_on: t.followUpOn });
      })();
    });
  }

  const fix =
    mine.length > 0 ? (
      <View style={[styles.box, styles.fix, { backgroundColor: theme.accentSoft }]}>
        <ThemedText type="smallBold">
          {mine.length} {mine.length === 1 ? 'task is' : 'tasks are'} waiting for you
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={3}>
          {mine
            .slice(0, 3)
            .map((t) => `“${t.title}”`)
            .join(', ')}
          {mine.length > 3 ? ` and ${mine.length - 3} more` : ''}: made from meetings before Kairos knew your names.
        </ThemedText>
        <View style={styles.row}>
          <Button label={mine.length === 1 ? 'Make it yours' : `Make all ${mine.length} yours`} size="sm" variant="soft" icon="check" onPress={() => void makeMine()} />
        </View>
      </View>
    ) : null;

  if (draft === null) {
    return (
      <>
        <Pressable
          role="button"
          accessibilityLabel={`Your names in meetings, ${summary}. Edit`}
          onPress={() => {
            setProblem(null);
            setDraft(names.join(', '));
          }}
          style={(state) => [
            styles.box,
            settingStyles.summary,
            { backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? theme.backgroundSelected : theme.backgroundElement },
          ]}>
          <ThemedText type="smallBold">Your names in meetings</ThemedText>
          <ThemedText type="small" style={{ color: names.length > 0 ? theme.textSecondary : theme.warning }}>
            {summary}
          </ThemedText>
          <RowChevron />
        </Pressable>
        {fix}
      </>
    );
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Your names in meetings</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {WHY} Separate them with commas; up to 8.
      </ThemedText>
      <ThemedTextInput value={draft} onChangeText={setDraft} accessibilityLabel="Your names in meetings" placeholder="Konrad Poręba, Konrad P." autoComplete="off" autoCapitalize="words" />
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <Button label="Save" size="sm" variant="soft" icon="check" onPress={() => void save()} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={() => setDraft(null)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
  },
  fix: {
    marginHorizontal: Spacing.three,
    marginBottom: Spacing.three,
    borderRadius: 12,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
