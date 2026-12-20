import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { RereadItem } from '@/lib/meeting-notes';
import { rereadMeeting } from '@/lib/meeting-notes-api';
import { formatDay } from '@/lib/tasks';

type State =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'error'; message: string }
  | { kind: 'items'; items: RereadItem[] }
  | { kind: 'added'; count: number };

/** Who an item is for, as the list shows it. */
function ownerText(item: RereadItem): string {
  if (item.owner === 'me') return 'Yours';
  if (item.owner === 'other' && item.people[0]) return `Waiting for ${item.people[0]}`;
  return 'Yours (unclear who)';
}

/**
 * "Re-read meeting" (S-12): reads the meeting again (Wispr's latest text when connected) and
 * lists its action items. Items that are already tasks from this meeting are greyed out; the
 * others start unticked, and Add creates only the ticked ones, as the owner's own tasks.
 */
export function RereadSheet({ noteId }: { noteId: string }) {
  const theme = useTheme();
  const { addMeetingTasks, taskById } = useTasks();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const now = new Date();

  // An item marked as a task that is since gone (deleted) is offered again.
  const isExisting = (item: RereadItem) => {
    const t = item.existingTaskId ? taskById.get(item.existingTaskId) : undefined;
    return t !== undefined && !t.deletedAt;
  };

  async function read() {
    setState({ kind: 'reading' });
    setTicked(new Set());
    const result = await rereadMeeting(noteId);
    setState('error' in result ? { kind: 'error', message: result.error } : { kind: 'items', items: result.items });
  }

  async function add(items: RereadItem[]) {
    const picked = items.filter((_, i) => ticked.has(i));
    if (picked.length === 0) return;
    try {
      await addMeetingTasks(noteId, picked);
      setState({ kind: 'added', count: picked.length });
    } catch {
      setState({ kind: 'error', message: "Couldn't save on this device. Try again." });
    }
  }

  const toggle = (i: number) =>
    setTicked((was) => {
      const next = new Set(was);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  if (state.kind === 'idle' || state.kind === 'added' || state.kind === 'error') {
    return (
      <View style={styles.section}>
        <ActionButton label="Re-read meeting" variant="secondary" onPress={() => void read()} />
        <ThemedText type="small" role={state.kind === 'idle' ? undefined : 'status'} themeColor="textSecondary">
          {state.kind === 'added'
            ? `Added ${state.count} ${state.count === 1 ? 'task' : 'tasks'}.`
            : state.kind === 'error'
              ? state.message
              : 'Reads it again and offers items the first read missed.'}
        </ThemedText>
      </View>
    );
  }

  if (state.kind === 'reading') {
    return (
      <View style={styles.section}>
        <ActionButton label="Reading…" variant="secondary" onPress={() => undefined} disabled />
      </View>
    );
  }

  const { items } = state;
  const fresh = items.filter((item) => !isExisting(item)).length;
  return (
    <View style={[styles.sheet, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Re-read meeting">
      <ThemedText type="smallBold">
        {items.length === 0 ? 'No action items found.' : fresh === 0 ? 'Every item is already a task.' : 'Tick what to add'}
      </ThemedText>
      {items.map((item, i) => {
        const existing = isExisting(item);
        const on = ticked.has(i);
        return (
          <Pressable
            key={`${i}-${item.title}`}
            role="checkbox"
            aria-checked={on}
            accessibilityState={{ disabled: existing, checked: on }}
            disabled={existing}
            onPress={() => toggle(i)}
            style={[styles.item, existing && styles.greyed]}>
            <View style={[styles.box, { borderColor: existing ? theme.backgroundSelected : theme.textSecondary, backgroundColor: on ? theme.accent : 'transparent' }]}>
              {on ? (
                <ThemedText type="smallBold" style={{ color: theme.onAccent, fontSize: 12, lineHeight: 14 }}>
                  ✓
                </ThemedText>
              ) : null}
            </View>
            <View style={styles.grow}>
              <ThemedText type="small">{item.title}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {existing ? 'Already a task' : ownerText(item)}
                {item.dueDate ? ` · due ${formatDay(item.dueDate, null, now)}` : ''}
              </ThemedText>
              {item.quote ? (
                <ThemedText type="small" themeColor="textSecondary">
                  “{item.quote}”
                </ThemedText>
              ) : null}
            </View>
          </Pressable>
        );
      })}
      <View style={styles.actions}>
        {fresh > 0 ? (
          <ActionButton
            label={ticked.size > 0 ? `Add ${ticked.size} ${ticked.size === 1 ? 'task' : 'tasks'}` : 'Add'}
            onPress={() => void add(items)}
            disabled={ticked.size === 0}
          />
        ) : null}
        <ActionButton label="Close" variant="secondary" onPress={() => setState({ kind: 'idle' })} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.one,
  },
  sheet: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  greyed: {
    opacity: 0.5,
  },
  box: {
    width: 18,
    height: 18,
    marginTop: 1,
    borderRadius: 4,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grow: {
    flex: 1,
    gap: Spacing.half,
  },
  actions: {
    gap: Spacing.two,
  },
});
