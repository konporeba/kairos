import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type ChecklistItem, type PendingTask } from '@/lib/tasks';
import { randomUuid } from '@/lib/uuid';

const NONE: ChecklistItem[] = [];

/**
 * A task's checklist: add, tick, edit and remove items. Each change saves at once (the whole
 * list is one field, so the latest edit of it wins on every device).
 */
export function TaskChecklist({ task }: { task: PendingTask }) {
  const theme = useTheme();
  const { update } = useTasks();
  const items = task.checklist ?? NONE;
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  // The list as last written here. Each change builds on it, not on the rendered list, so two
  // quick changes (add, add) don't overwrite each other before the screen catches up.
  const latest = useRef(items);
  const writing = useRef(0);
  useEffect(() => {
    if (writing.current === 0) latest.current = items;
  }, [items]);

  async function save(change: (current: ChecklistItem[]) => ChecklistItem[]) {
    const next = change(latest.current);
    latest.current = next;
    writing.current += 1;
    try {
      await update(task.id, { checklist: next });
      setError(null);
    } catch {
      setError("Couldn't save on this device. Try again.");
    } finally {
      writing.current -= 1;
    }
  }

  function add() {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void save((current) => [...current, { id: randomUuid(), text, done: false }]);
  }

  function commitEdit(item: ChecklistItem) {
    const text = editing[item.id]?.trim();
    setEditing(({ [item.id]: _done, ...rest }) => rest);
    if (text === undefined || text === item.text) return;
    // An item emptied by editing is removed.
    void save((current) =>
      text ? current.map((i) => (i.id === item.id ? { ...i, text } : i)) : current.filter((i) => i.id !== item.id),
    );
  }

  const done = items.filter((i) => i.done).length;

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Checklist{items.length > 0 ? ` · ${done}/${items.length}` : ''}</ThemedText>
      {items.map((item) => (
        <View key={item.id} style={styles.item}>
          <Pressable
            role="checkbox"
            aria-checked={item.done}
            accessibilityLabel={item.done ? `Untick "${item.text}"` : `Tick "${item.text}"`}
            hitSlop={8}
            onPress={() => void save((current) => current.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)))}
            style={[
              styles.box,
              {
                borderColor: item.done ? theme.accent : theme.textSecondary,
                backgroundColor: item.done ? theme.accent : 'transparent',
              },
            ]}>
            {item.done ? (
              <ThemedText type="smallBold" style={[styles.tick, { color: theme.onAccent }]}>
                ✓
              </ThemedText>
            ) : null}
          </Pressable>
          <ThemedTextInput
            value={editing[item.id] ?? item.text}
            onChangeText={(text) => setEditing((current) => ({ ...current, [item.id]: text }))}
            onBlur={() => commitEdit(item)}
            onSubmitEditing={() => commitEdit(item)}
            accessibilityLabel="Checklist item"
            style={[styles.text, item.done && { color: theme.textSecondary, textDecorationLine: 'line-through' }]}
          />
          <Pressable
            role="button"
            accessibilityLabel={`Remove "${item.text}"`}
            hitSlop={8}
            onPress={() => void save((current) => current.filter((i) => i.id !== item.id))}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              ×
            </ThemedText>
          </Pressable>
        </View>
      ))}
      <ThemedTextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={add}
        placeholder="Add an item — type, then Enter"
        accessibilityLabel="Add a checklist item"
      />
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  box: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: {
    fontSize: 12,
    lineHeight: 15,
  },
  text: {
    flex: 1,
  },
});
