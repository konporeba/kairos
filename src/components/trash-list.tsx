import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { EmptyState } from '@/components/section-header';
import { TaskGroup } from '@/components/task-group';
import { ThemedText } from '@/components/themed-text';
import { showActions, showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { TRASH_DAYS, trashOf } from '@/lib/smart-lists';

/** "today", "yesterday", "3 days ago". */
function deletedAgo(at: string, now: Date): string {
  const days = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(new Date(at).setHours(0, 0, 0, 0)).getTime()) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/**
 * TickTick's Trash: tasks deleted in the last 30 days, newest first, each with Restore (its
 * subtasks deleted with it come back too). Nothing here is deleted for good: Kairos keeps
 * deleted tasks, so AI activity can still undo them.
 */
export function TrashList({ now }: { now: Date }) {
  const theme = useTheme();
  const { tasks, lists, restore, remove } = useTasks();
  const items = useMemo(() => trashOf(tasks, now), [tasks, now]);
  const listName = new Map(lists.map((l) => [l.id, l.name]));

  if (items.length === 0) {
    return <EmptyState icon="trash" title="Trash is empty" hint={`Tasks you delete show here for ${TRASH_DAYS} days.`} />;
  }

  const restoreOne = async (id: string, title: string, subtaskIds: string[]) => {
    try {
      await restore(id, subtaskIds);
      showUndo(`Restored "${title}"`, () => void remove(id));
    } catch {
      showActions("Couldn't restore on this device. Try again.", []);
    }
  };

  return (
    <View style={styles.wrap}>
      <ThemedText type="small" themeColor="textSecondary">
        Deleted in the last {TRASH_DAYS} days. Restore puts a task back where it was.
      </ThemedText>
      <TaskGroup>
        {items.map(({ task, subtaskIds }) => (
          <View key={task.id} style={[styles.row, { borderBottomColor: theme.border }]}>
            <Icon name="trash" size={16} color={theme.textTertiary} />
            <View style={styles.text}>
              <ThemedText numberOfLines={2} style={{ color: theme.textSecondary }}>
                {task.title}
              </ThemedText>
              <ThemedText type="caption" themeColor="textTertiary" numberOfLines={1}>
                {[
                  `Deleted ${deletedAgo(task.deletedAt as string, now)}`,
                  task.listId ? (listName.get(task.listId) ?? null) : 'Inbox',
                  subtaskIds.length > 0 ? `${subtaskIds.length} subtask${subtaskIds.length === 1 ? '' : 's'}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </ThemedText>
            </View>
            <Button label="Restore" icon="undo" size="sm" variant="secondary" onPress={() => void restoreOne(task.id, task.title, subtaskIds)} />
          </View>
        ))}
      </TaskGroup>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingVertical: Spacing.two + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: {
    flex: 1,
    gap: 2,
  },
});
