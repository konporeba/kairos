import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { linkableTasks, type Project } from '@/lib/projects';

/** Rows shown at once; the filter finds the rest. */
const SHOWN = 50;

const tasksText = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

/** Picks open tasks to put in a project, in one tap. Undo puts each back where it was. */
export function AddTasks({ project, onDone }: { project: Project; onDone: () => void }) {
  const theme = useTheme();
  const now = useNow();
  const { tasks, projects, linkTasks } = useTasks();
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const found = linkableTasks(tasks, projects, project.id, filter, now);
  // A picked task may have been completed, deleted or added on another device meanwhile.
  const chosen = linkableTasks(tasks, projects, project.id, '', now).filter(({ task }) => picked.has(task.id));

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function add() {
    if (saving || chosen.length === 0) return;
    setSaving(true);
    const before = chosen.map(({ task }) => ({ taskId: task.id, projectId: task.projectId }));
    try {
      await linkTasks(before.map(({ taskId }) => ({ taskId, projectId: project.id })));
      showUndo(`Added ${tasksText(before.length)} to "${project.name}"`, () => void linkTasks(before));
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
      setSaving(false);
    }
  }

  return (
    <View style={styles.wrap}>
      <ThemedText type="smallBold">Add tasks</ThemedText>
      <ThemedTextInput value={filter} onChangeText={setFilter} placeholder="Find a task" accessibilityLabel="Find a task" autoCapitalize="none" />
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        {chosen.length > 0 ? <Choice label={`Add ${tasksText(chosen.length)}`} selected onPress={() => void add()} /> : null}
        <Button label="Cancel" size="sm" variant="ghost" onPress={onDone} />
      </View>
      {found.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          {filter.trim() ? 'No open task matches.' : 'Every open task is already here.'}
        </ThemedText>
      ) : null}
      {found.slice(0, SHOWN).map(({ task, project: other }) => {
        const on = picked.has(task.id);
        return (
          <Pressable
            key={task.id}
            role="checkbox"
            aria-checked={on}
            accessibilityLabel={other ? `${task.title}, in ${other.name}` : task.title}
            onPress={() => toggle(task.id)}
            style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
            <View style={[styles.box, { borderColor: on ? theme.accent : theme.textSecondary, backgroundColor: on ? theme.accent : 'transparent' }]}>
              {on ? (
                <ThemedText type="smallBold" style={[styles.tick, { color: theme.onAccent }]}>
                  ✓
                </ThemedText>
              ) : null}
            </View>
            <View style={styles.main}>
              <ThemedText>{task.title}</ThemedText>
              {other ? (
                <ThemedText type="small" themeColor="textSecondary">
                  In {other.name}
                </ThemedText>
              ) : null}
            </View>
          </Pressable>
        );
      })}
      {found.length > SHOWN ? (
        <ThemedText type="small" themeColor="textSecondary">
          {found.length - SHOWN} more. Type above to find them.
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  box: {
    width: 22,
    height: 22,
    marginTop: 1,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: {
    fontSize: 13,
    lineHeight: 16,
  },
  main: {
    flex: 1,
  },
});
