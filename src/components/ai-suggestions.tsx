import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import {
  type AiChange,
  describeValue,
  fieldLabel,
  isMeetingSuggestion,
  KEEP_FIELD,
  meetingSuggestionLabel,
  pendingSuggestions,
  waitingCandidate,
} from '@/lib/ai-changes';
import type { PendingTask } from '@/lib/tasks';

/** Called after a field took a new value from the AI log (accept or undo), so a form can follow. */
export type OnAiValue = (field: string, value: unknown) => void;

/**
 * The AI's open suggestions for one task: "Suggested: ~Work · #client · Important", with
 * Accept all, and Accept / Dismiss per item. Accepting makes the value the owner's own, so the
 * AI never changes it again.
 */
export function AiSuggestions({ task, onValue, onDeleted }: { task: PendingTask; onValue?: OnAiValue; onDeleted?: () => void }) {
  const theme = useTheme();
  const { aiChanges, tasks, lists, tags, acceptSuggestion, dismissSuggestion, dismissSuggestionsFor } = useTasks();
  const all = pendingSuggestions(aiChanges, tasks).filter((c) => c.rowId === task.id);
  if (all.length === 0) return null;
  const meeting = all.filter(isMeetingSuggestion);
  const open = all.filter((c) => !isMeetingSuggestion(c));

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
      {meeting.map((c) => (
        <MeetingSuggestion key={c.id} change={c} onValue={onValue} onDeleted={onDeleted} />
      ))}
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
 * A meeting suggestion (S-12) as its own chip. "From meeting · keep?": Keep leaves the task as
 * it is, Delete deletes it (with Undo). "Waiting for Anna?" / "Someone else's?": Yes opens the
 * waiting-for name, prefilled with the AI's guess, and saves it with the usual follow-up (3
 * days, or the due date when sooner); No dismisses it.
 */
export function MeetingSuggestion({
  change,
  onValue,
  onDeleted,
}: {
  change: AiChange;
  onValue?: OnAiValue;
  /** The task was deleted from here. */
  onDeleted?: () => void;
}) {
  const theme = useTheme();
  const { acceptSuggestion, dismissSuggestion, deleteSuggestedTask, restore, currentTask } = useTasks();
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const sure = change.confidence !== null ? ` · ${Math.round(change.confidence * 100)}% sure` : '';
  const fromPhoto = currentTask(change.rowId)?.captureKind === 'photo';
  const source = fromPhoto ? 'photo' : 'meeting';

  async function keep() {
    await acceptSuggestion(change.id);
  }

  async function remove() {
    const title = currentTask(change.rowId)?.title ?? 'the task';
    const subtaskIds = await deleteSuggestedTask(change.id);
    if (subtaskIds === null) return setNote('Changed since');
    showUndo(`Deleted "${title}"`, () => void restore(change.rowId, subtaskIds));
    onDeleted?.();
  }

  async function startWaiting() {
    if (name === null || !name.trim()) return setNote('Type who it waits on.');
    if (!(await acceptSuggestion(change.id, name))) return setNote('Changed since');
    const now = currentTask(change.rowId);
    onValue?.('waiting_for', now?.waitingFor ?? name.trim());
    onValue?.('follow_up_on', now?.followUpOn ?? null);
    setName(null);
  }

  const button = (label: string, onPress: () => void, strong = false, a11y?: string) => (
    <Pressable role="button" accessibilityLabel={a11y ?? label} onPress={onPress}>
      <ThemedText type={strong ? 'smallBold' : 'small'} themeColor={strong ? undefined : 'textSecondary'} style={strong ? { color: theme.accent } : undefined}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.meeting}>
      <View style={styles.row}>
        <ThemedText type="small" style={styles.grow}>
          {meetingSuggestionLabel(change, fromPhoto)}
          <ThemedText type="small" themeColor="textSecondary">
            {sure}
          </ThemedText>
        </ThemedText>
        {note ? (
          <ThemedText type="small" themeColor="textSecondary">
            {note}
          </ThemedText>
        ) : null}
        {change.field === KEEP_FIELD ? (
          <>
            {button('Keep', () => void keep(), true, `Keep the task from the ${source}`)}
            {button('Delete', () => void remove(), false, `Delete the task from the ${source}`)}
          </>
        ) : name === null ? (
          <>
            {button('Yes', () => setName(waitingCandidate(change) ?? ''), true, 'Yes, someone else owes this')}
            {button('No', () => void dismissSuggestion(change.id), false, "No, it's mine")}
          </>
        ) : null}
      </View>
      {name !== null ? (
        <View style={styles.row}>
          <ThemedTextInput
            value={name}
            onChangeText={setName}
            onSubmitEditing={() => void startWaiting()}
            placeholder="Who owes it — e.g. Anna"
            accessibilityLabel="Waiting for"
            autoCapitalize="words"
            autoFocus
            maxLength={80}
            style={styles.grow}
          />
          {button('Save', () => void startWaiting(), true, 'Save waiting for')}
          {button('Cancel', () => setName(null))}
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
  meeting: {
    gap: Spacing.two,
  },
  mark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
});
