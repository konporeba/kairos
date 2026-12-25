import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { List } from '@/lib/lists';

/** Rename, move to a folder, or delete (its tasks go to the Inbox; Undo puts them back). */
export function ListEditor({ list, onDone, onDeleted }: { list: List; onDone: () => void; onDeleted: () => void }) {
  const theme = useTheme();
  const { folders, updateList, removeList, restoreList } = useTasks();
  const [name, setName] = useState(list.name);
  const liveFolders = folders.filter((f) => !f.deletedAt).sort((a, b) => a.name.localeCompare(b.name));
  const currentFolder = liveFolders.some((f) => f.id === list.folderId) ? list.folderId : null;
  const [folderId, setFolderId] = useState<string | null>(currentFolder);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return setError('A list needs a name.');
    const fields: { name?: string; folder_id?: string | null } = {};
    if (trimmed !== list.name) fields.name = trimmed;
    if (folderId !== currentFolder) fields.folder_id = folderId;
    try {
      if (Object.keys(fields).length > 0) await updateList(list.id, fields);
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function remove() {
    try {
      const moved = await removeList(list.id);
      showUndo(`Deleted list "${list.name}"${moved.length ? ` · ${moved.length} ${moved.length === 1 ? 'task' : 'tasks'} moved to Inbox` : ''}`, () =>
        void restoreList(list.id, moved),
      );
      onDeleted();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  return (
    <View style={styles.editor}>
      <ThemedTextInput value={name} onChangeText={setName} accessibilityLabel="List name" />
      <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Folder">
        <Choice label="No folder" selected={folderId === null} onPress={() => setFolderId(null)} />
        {liveFolders.map((f) => (
          <Choice key={f.id} label={f.name} selected={folderId === f.id} onPress={() => setFolderId(f.id)} />
        ))}
      </View>
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        <Button label="Save" icon="check" size="sm" variant="primary" onPress={() => void save()} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={onDone} />
        <Button label="Delete list" icon="trash" size="sm" variant="danger" onPress={() => void remove()} />
      </View>
    </View>
  );
}

/**
 * "Sort with AI" for a list's open tasks (S-04), asked once more before it runs: the AI may set
 * the list, tags, priority and keywords of every task here that the owner has not set by hand.
 * Each change is logged on the AI activity screen and can be undone.
 */
export function SortList({ taskIds, startConfirmed = false }: { taskIds: string[]; startConfirmed?: boolean }) {
  const { sortWithAi } = useTasks();
  const theme = useTheme();
  const [stage, setStage] = useState<'idle' | 'confirm' | 'sorting'>(startConfirmed ? 'confirm' : 'idle');
  const [note, setNote] = useState<string | null>(null);
  const n = taskIds.length;
  if (n === 0) return null;

  async function run() {
    setStage('sorting');
    setNote(null);
    const outcome = await sortWithAi(taskIds);
    setStage('idle');
    if (!outcome.ok) return setNote(outcome.message);
    setNote(
      `Sorted ${outcome.sorted} of ${outcome.sorted + outcome.failed + outcome.busy}.` +
        (outcome.failed > 0 ? ' The rest will be tried again later.' : '') +
        (outcome.busy > 0 ? ` ${outcome.busy} already being sorted — try again in a moment.` : '') +
        ' Changes are on the AI activity screen.',
    );
  }

  return (
    <View style={styles.editor}>
      {stage === 'confirm' ? (
        <View style={[styles.confirm, { backgroundColor: theme.accentSoft }]}>
          <ThemedText type="small">
            Sort {n} open {n === 1 ? 'task' : 'tasks'} with AI? Fields you set stay as they are.
          </ThemedText>
          <View style={styles.confirmRow}>
            <Button label="Sort" size="sm" variant="primary" icon="sparkles" onPress={() => void run()} />
            <Button label="Cancel" size="sm" variant="ghost" onPress={() => setStage('idle')} />
          </View>
        </View>
      ) : (
        <Button
          label={stage === 'sorting' ? 'Sorting…' : 'Sort with AI'}
          size="sm"
          variant="soft"
          icon="sparkles"
          busy={stage === 'sorting'}
          disabled={stage === 'sorting'}
          onPress={() => setStage('confirm')}
          style={styles.sortButton}
        />
      )}
      {note ? (
        <ThemedText type="small" role="status" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  confirm: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: 18,
  },
  confirmRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  sortButton: {
    alignSelf: 'flex-start',
  },
  editor: {
    gap: Spacing.two,
  },
});
