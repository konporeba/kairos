import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type AiChange, describeValue, fieldLabel, pendingSuggestions } from '@/lib/ai-changes';
import type { PendingTask } from '@/lib/tasks';

/** Called after a field took a new value from the AI log (accept or undo), so a form can follow. */
export type OnAiValue = (field: string, value: unknown) => void;

/**
 * The AI's open suggestions for one task: "Suggested: ~Work · #client · Important", with
 * Accept all, and Accept / Dismiss per item. Accepting makes the value the owner's own, so the
 * AI never changes it again.
 */
export function AiSuggestions({ task, onValue }: { task: PendingTask; onValue?: OnAiValue }) {
  const theme = useTheme();
  const { aiChanges, tasks, lists, tags, acceptSuggestion, dismissSuggestion, dismissSuggestionsFor } = useTasks();
  const open = pendingSuggestions(aiChanges, tasks).filter((c) => c.rowId === task.id);
  if (open.length === 0) return null;

  const accept = async (changes: AiChange[]) => {
    for (const c of changes) {
      if (await acceptSuggestion(c.id)) onValue?.(c.field, c.after);
    }
  };

  return (
    <View
      style={[styles.strip, { backgroundColor: theme.backgroundElement }]}
      role="region"
      accessibilityLabel="AI suggestions">
      <ThemedText type="smallBold">AI suggests</ThemedText>
      {open.map((c) => (
        <View key={c.id} style={styles.row}>
          <ThemedText type="small" style={styles.grow}>
            {fieldLabel(c.field)}: {describeValue(c.field, c.after, lists, tags)}
            {c.confidence !== null ? (
              <ThemedText type="small" themeColor="textSecondary">
                {` · ${Math.round(c.confidence * 100)}% sure`}
              </ThemedText>
            ) : null}
          </ThemedText>
          <Pressable role="button" accessibilityLabel={`Accept ${fieldLabel(c.field)}`} onPress={() => void accept([c])}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Accept
            </ThemedText>
          </Pressable>
          <Pressable role="button" accessibilityLabel={`Dismiss ${fieldLabel(c.field)}`} onPress={() => void dismissSuggestion(c.id)}>
            <ThemedText type="small" themeColor="textSecondary">
              Dismiss
            </ThemedText>
          </Pressable>
        </View>
      ))}
      {open.length > 1 ? (
        <View style={styles.row}>
          <Pressable role="button" onPress={() => void accept(open)}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Accept all
            </ThemedText>
          </Pressable>
          <Pressable role="button" onPress={() => void dismissSuggestionsFor(task.id)}>
            <ThemedText type="small" themeColor="textSecondary">
              Dismiss all
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/**
 * "AI · Undo" beside a field the AI set and the task still shows. Undo puts the field back as
 * the owner's own value (the AI leaves it alone from then on).
 */
export function AiMark({ change, onValue }: { change: AiChange | undefined; onValue?: OnAiValue }) {
  const theme = useTheme();
  const { undoAi } = useTasks();
  const [note, setNote] = useState<string | null>(null);
  if (!change) return null;

  async function undo(c: AiChange) {
    const { undone } = await undoAi([c.id]);
    if (undone.includes(c.id)) onValue?.(c.field, c.before);
    else setNote('Changed since');
  }

  return (
    <View style={styles.mark}>
      <ThemedText type="small" themeColor="textSecondary">
        AI{change.confidence !== null ? ` ${Math.round(change.confidence * 100)}%` : ''} ·
      </ThemedText>
      {note ? (
        <ThemedText type="small" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : (
        <Pressable role="button" accessibilityLabel={`Undo the AI's ${fieldLabel(change.field).toLowerCase()}`} onPress={() => void undo(change)}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Undo
          </ThemedText>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  grow: {
    flex: 1,
  },
  mark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
});
