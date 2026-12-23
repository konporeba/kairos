import { Pressable, StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { type ChatMessage, type Choice, proposalLines, replyState } from '@/lib/chat';

type Props = {
  message: ChatMessage;
  /** Whether choices and the proposal's buttons can be used (the newest reply, no request running). */
  active: boolean;
  /** The note shown after this reply's Undo ran, if it did. */
  undoNote?: string | null;
  /** Every change of this reply is undone already (here or in AI activity). */
  undone?: boolean;
  onPick(choice: Choice): void;
  onConfirm(): void;
  onCancel(): void;
  onUndo(): void;
  onRetry(): void;
};

const PROPOSAL_NOTE: Partial<Record<ReturnType<typeof replyState>, string>> = {
  confirmed: 'Confirmed.',
  cancelled: 'Cancelled — nothing changed.',
  'proposal-failed': 'Stopped before finishing; what was applied can be undone.',
};

/** One chat message (S-17): the owner's on the right; a reply on the left with its choices, proposal, Undo or Try again. */
export function ChatMessageView({ message, active, undoNote, undone = false, onPick, onConfirm, onCancel, onUndo, onRetry }: Props) {
  const theme = useTheme();
  const owner = message.role === 'owner';
  const state = replyState(message);

  const link = (label: string, onPress: () => void, disabled = false) => (
    <Pressable role="button" hitSlop={6} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <ThemedText type="smallBold" themeColor={disabled ? 'textSecondary' : undefined} style={disabled ? undefined : { color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={[styles.wrap, owner ? styles.right : styles.left]}>
      <View style={[styles.bubble, { backgroundColor: owner ? theme.accent : theme.backgroundElement }]}>
        <ThemedText type="small" selectable style={owner ? { color: theme.onAccent } : undefined}>
          {message.body}
        </ThemedText>
      </View>

      {!owner && state === 'choices' && message.choices ? (
        <View style={styles.choices}>
          {message.choices.map((c, i) => (
            <ActionButton key={i} label={c.label} variant="secondary" disabled={!active} onPress={() => onPick(c)} />
          ))}
        </View>
      ) : null}

      {!owner && message.proposal ? (
        <View style={[styles.card, { borderColor: theme.backgroundElement }]} role="region" accessibilityLabel="Proposed change">
          <ThemedText type="smallBold">{message.proposal.summary}</ThemedText>
          {proposalLines(message.proposal).map((l, i) => (
            <ThemedText key={i} type="small" themeColor="textSecondary">
              • {l}
            </ThemedText>
          ))}
          {message.proposal_status === 'pending' ? (
            <View style={styles.buttons}>
              <View style={styles.grow}>
                <ActionButton label="Confirm" disabled={!active} onPress={onConfirm} />
              </View>
              <View style={styles.grow}>
                <ActionButton label="Cancel" variant="secondary" disabled={!active} onPress={onCancel} />
              </View>
            </View>
          ) : PROPOSAL_NOTE[state] ? (
            <ThemedText type="small" themeColor="textSecondary">
              {PROPOSAL_NOTE[state]}
            </ThemedText>
          ) : null}
        </View>
      ) : null}

      {!owner && (message.batch_ids.length > 0 || state === 'failed') ? (
        <View style={styles.links}>
          {message.batch_ids.length > 0 ? (undoNote || undone ? <ThemedText type="small" themeColor="textSecondary">{undoNote ?? 'Undone.'}</ThemedText> : link('Undo', onUndo)) : null}
          {/* After a partial apply a resend could repeat it, so no Try again then. */}
          {state === 'failed' && message.batch_ids.length === 0 ? link('Try again', onRetry, !active) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.one, maxWidth: '88%' },
  left: { alignSelf: 'flex-start' },
  right: { alignSelf: 'flex-end' },
  bubble: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.three, borderRadius: Spacing.three },
  choices: { gap: Spacing.one },
  card: { gap: Spacing.one, padding: Spacing.three, borderRadius: Spacing.three, borderWidth: 1 },
  buttons: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
  grow: { flex: 1 },
  links: { flexDirection: 'row', gap: Spacing.three },
});
