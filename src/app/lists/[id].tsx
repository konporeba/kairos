import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState, SectionHeader } from '@/components/section-header';
import { TaskGroup } from '@/components/task-group';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type List, tasksInList } from '@/lib/lists';
import { listTasks } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

/** Rename, move to a folder, or delete (its tasks go to the Inbox; Undo puts them back). */
function ListEditor({ list, onDone }: { list: List; onDone: () => void }) {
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
      goBack();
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
function SortList({ taskIds }: { taskIds: string[] }) {
  const { sortWithAi } = useTasks();
  const theme = useTheme();
  const [stage, setStage] = useState<'idle' | 'confirm' | 'sorting'>('idle');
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

/** One list (or "all" / "inbox"): its tasks, capturing into it. */
export default function ListScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, lists, loaded } = useTasks();
  const [editing, setEditing] = useState(false);
  const now = new Date();

  const list = id === 'all' || id === 'inbox' ? null : lists.find((l) => l.id === id && !l.deletedAt);
  const missing = loaded && id !== 'all' && id !== 'inbox' && !list;
  const title = id === 'all' ? 'All tasks' : id === 'inbox' ? 'Inbox' : (list?.name ?? 'List');
  const { open, completed } =
    id === 'all' ? listTasks(tasks, now) : tasksInList(tasks, lists, list ? list.id : null, now);

  return (
    <TaskScreen
      listId={list ? list.id : null}
      header={
        <View style={styles.header}>
          <View style={styles.topRow}>
            <BackButton label="Back to Lists" onPress={goBack} />
            {list && !editing ? (
              <Button label="Edit" size="sm" variant="ghost" icon="pencil" onPress={() => setEditing(true)} />
            ) : null}
          </View>
          <ScreenTitle kicker="List" title={title} />
          {list && editing ? <ListEditor key={list.id} list={list} onDone={() => setEditing(false)} /> : null}
          {id !== 'all' && !editing && !missing ? <SortList taskIds={open.map((t) => t.id)} /> : null}
        </View>
      }>
      {missing ? (
        <EmptyState icon="search" title="List not found" hint="It may have been deleted on another device." />
      ) : (
        <>
          {open.length > 0 ? (
            <TaskGroup>
              {open.map((task) => (
                <TaskRow key={task.id} task={task} now={now} />
              ))}
            </TaskGroup>
          ) : null}
          {loaded && open.length === 0 ? (
            <ThemedView type="backgroundElement" style={styles.empty}>
              <ThemedText type="smallBold">No open tasks</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Type below to capture{list ? ` into ${list.name}` : ''}.
              </ThemedText>
            </ThemedView>
          ) : null}
          {completed.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader
                title="Completed"
                icon="checkCircle"
                tone="accent"
                count={completed.length}
                right={
                  <ThemedText type="small" themeColor="textSecondary">
                    Last 7 days
                  </ThemedText>
                }
              />
              {completed.length > 0 ? (
                <TaskGroup>
                  {completed.map((task) => (
                    <TaskRow key={task.id} task={task} now={now} />
                  ))}
                </TaskGroup>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </TaskScreen>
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
  header: {
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  editor: {
    gap: Spacing.two,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
});
