import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { TAG_SWATCH } from '@/components/tag-chip';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState, SectionHeader } from '@/components/section-header';
import { TaskGroup } from '@/components/task-group';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { TAG_COLOURS, type Tag, tasksWithTag } from '@/lib/tags';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

/** Rename, recolour, or delete (it stops showing on every task; Undo brings it back). */
function TagEditor({ tag, onDone }: { tag: Tag; onDone: () => void }) {
  const theme = useTheme();
  const { updateTag, removeTag, restoreTag } = useTasks();
  const [name, setName] = useState(tag.name);
  const [colour, setColour] = useState<string | null>(tag.colour);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmed = name.trim().replace(/^#/, '');
    if (!trimmed) return setError('A tag needs a name.');
    const fields: { name?: string; colour?: string | null } = {};
    if (trimmed !== tag.name) fields.name = trimmed;
    if (colour !== tag.colour) fields.colour = colour;
    try {
      if (Object.keys(fields).length > 0) await updateTag(tag.id, fields);
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function remove() {
    try {
      await removeTag(tag.id);
      showUndo(`Deleted tag "${tag.name}"`, () => void restoreTag(tag.id));
      goBack();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  return (
    <View style={styles.editor}>
      <ThemedTextInput value={name} onChangeText={setName} accessibilityLabel="Tag name" />
      <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Colour">
        <Choice label="No colour" selected={colour === null} onPress={() => setColour(null)} />
        {TAG_COLOURS.map((c) => (
          <Pressable
            key={c}
            role="radio"
            aria-checked={colour === c}
            accessibilityLabel={c}
            onPress={() => setColour(c)}
            style={[
              styles.swatch,
              { backgroundColor: TAG_SWATCH[c], borderColor: colour === c ? theme.text : 'transparent' },
            ]}
          />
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
        <Button label="Delete tag" icon="trash" size="sm" variant="danger" onPress={() => void remove()} />
      </View>
    </View>
  );
}

/** One tag: its open (and recently completed) tasks; a capture here gets the tag. */
export default function TagScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, tags, loaded } = useTasks();
  const [editing, setEditing] = useState(false);
  const now = new Date();

  const tag = tags.find((t) => t.id === id && !t.deletedAt);
  const { open, completed } = tag ? tasksWithTag(tasks, tag.id, now) : { open: [], completed: [] };

  return (
    <TaskScreen
      tagIds={tag ? [tag.id] : undefined}
      header={
        <View style={styles.header}>
          <View style={styles.topRow}>
            <BackButton label="Back to Lists" onPress={goBack} />
            {tag && !editing ? (
              <Button label="Edit" size="sm" variant="ghost" icon="pencil" onPress={() => setEditing(true)} />
            ) : null}
          </View>
          <View style={styles.titleRow}>
            {tag?.colour ? <View style={[styles.dot, { backgroundColor: TAG_SWATCH[tag.colour] }]} /> : null}
            <ScreenTitle kicker="Tag" title={tag ? `#${tag.name}` : 'Tag'} />
          </View>
          {tag && editing ? <TagEditor key={tag.id} tag={tag} onDone={() => setEditing(false)} /> : null}
        </View>
      }>
      {loaded && !tag ? (
        <EmptyState icon="search" title="Tag not found" hint="It may have been deleted on another device." />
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
            <EmptyState icon="checkCircle" title="No open tasks" hint="Type below to capture a task with this tag." />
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
  header: {
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  editor: {
    gap: Spacing.two,
  },
  swatch: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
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
