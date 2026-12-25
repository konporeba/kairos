import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { IconButton } from '@/components/button';
import { DatePicker } from '@/components/date-picker';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { FieldGroup } from '@/components/field-group';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { whenEdit, whenOf } from '@/lib/date-picker';
import type { PendingTask } from '@/lib/tasks';

/**
 * Subtasks of a top-level task: full tasks nested in it, each with its own date, time and
 * length (the calendar button beside it, or its own page), shown in the calendar and planned
 * like any task. Open, complete, and add one by typing a capture line (dates, `!` marks and
 * `#tags` work as in the capture bar). A new subtask goes into `listId`, the parent's list.
 */
export function TaskSubtasks({ task, listId }: { task: PendingTask; listId: string | null }) {
  const theme = useTheme();
  const { capture, subtasks, update } = useTasks();
  const [dating, setDating] = useState<PendingTask | null>(null);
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
            <View key={child.id} style={styles.row}>
              <View style={styles.flex}>
                <TaskRow task={child} now={now} hideParent bare={i === children.length - 1} />
              </View>
              {child.completedAt ? null : (
                <IconButton
                  icon="calendar"
                  size="sm"
                  variant="plain"
                  accessibilityLabel={`Date, time and length of "${child.title}"`}
                  onPress={() => setDating(child)}
                />
              )}
            </View>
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
      {dating ? (
        <DatePicker
          visible
          onClose={() => setDating(null)}
          value={whenOf(dating)}
          now={now}
          onDone={(next) => {
            const fields = whenEdit(dating, next);
            setDating(null);
            // One write, so a later due day counts as one postponement.
            if (Object.keys(fields).length > 0) void update(dating.id, fields);
          }}
        />
      ) : null}
    </FieldGroup>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  flex: {
    flex: 1,
    minWidth: 0,
  },
});
