import { useState } from 'react';
import { View } from 'react-native';

import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { FieldGroup } from '@/components/field-group';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { PendingTask } from '@/lib/tasks';

/**
 * Subtasks of a top-level task: open, complete, and add one by typing a capture line (dates,
 * `!` marks and `#tags` work as in the capture bar). A new subtask goes into `listId`, the
 * parent's list.
 */
export function TaskSubtasks({ task, listId }: { task: PendingTask; listId: string | null }) {
  const theme = useTheme();
  const { capture, subtasks } = useTasks();
  const children = subtasks(task.id);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const now = new Date();

  const [saving, setSaving] = useState(false);

  // Like the capture bar: the text stays until it is stored, so a failed write loses nothing.
  async function add() {
    if (!draft.trim() || saving) return;
    setSaving(true);
    try {
      await capture(draft, [], { listId, parentId: task.id });
      setDraft('');
      setError(null);
    } catch {
      setError("Couldn't save on this device. Your text is still here — try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <FieldGroup
      title="Subtasks"
      icon="subtask"
      count={children.length > 0 ? `${children.filter((t) => t.completedAt !== null).length}/${children.length}` : undefined}>
      {children.length > 0 ? (
        <View>
          {children.map((child, i) => (
            <TaskRow key={child.id} task={child} now={now} hideParent bare={i === children.length - 1} />
          ))}
        </View>
      ) : null}
      <ThemedTextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={() => void add()}
        placeholder="Add a subtask — e.g. book venue fri"
        accessibilityLabel="Add a subtask"
      />
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
    </FieldGroup>
  );
}
