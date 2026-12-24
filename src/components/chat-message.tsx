import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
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
    <Button key={label} label={label} size="sm" variant="ghost" icon={label === 'Undo' ? 'undo' : 'redo'} disabled={disabled} onPress={onPress} />
  );

  if (owner) {
    return (
      <View style={[styles.wrap, styles.right]}>
        <View style={[styles.bubble, styles.ownerBubble, { backgroundColor: theme.ink }]}>
          <ThemedText selectable style={[styles.body, { color: theme.onInk }]}>
            {message.body}
          </ThemedText>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.wrap, styles.left]}>
      <View style={styles.reply}>
        <AiAvatar />
        <View style={styles.replyBody}>
          <View style={[styles.bubble, styles.aiBubble, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText selectable style={styles.body}>
              {message.body}
            </ThemedText>
          </View>

          {state === 'choices' && message.choices ? (
            <View style={styles.choices}>
              {message.choices.map((c, i) => (
                <Button key={i} label={c.label} size="sm" variant="secondary" iconRight="arrowRight" disabled={!active} onPress={() => onPick(c)} />
              ))}
            </View>
          ) : null}

          {message.proposal ? (
            <View style={[styles.card, { backgroundColor: theme.q2Soft }]} role="region" accessibilityLabel="Proposed change">
              <ThemedText type="kicker" style={{ color: theme.q2 }}>
                Proposed change
              </ThemedText>
              <ThemedText type="smallBold">{message.proposal.summary}</ThemedText>
              {proposalLines(message.proposal).map((l, i) => (
                <View key={i} style={styles.line}>
                  <View style={[styles.bullet, { backgroundColor: theme.q2 }]} />
                  <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
                    {l}
                  </ThemedText>
                </View>
              ))}
              {message.proposal_status === 'pending' ? (
                <View style={styles.buttons}>
                  <Button label="Confirm" icon="check" variant="primary" disabled={!active} onPress={onConfirm} />
                  <Button label="Cancel" variant="ghost" disabled={!active} onPress={onCancel} />
                </View>
              ) : PROPOSAL_NOTE[state] ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {PROPOSAL_NOTE[state]}
                </ThemedText>
              ) : null}
            </View>
          ) : null}

          {message.batch_ids.length > 0 || state === 'failed' ? (
            <View style={styles.links}>
              {message.batch_ids.length > 0 ? (
                undoNote || undone ? (
                  <ThemedText type="caption" themeColor="textSecondary">
                    {undoNote ?? 'Undone.'}
                  </ThemedText>
                ) : (
                  link('Undo', onUndo)
                )
              ) : null}
              {/* After a partial apply a resend could repeat it, so no Try again then. */}
              {state === 'failed' && message.batch_ids.length === 0 ? link('Try again', onRetry, !active) : null}
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Kairos's mark beside its replies: a sparkle on a mint disc. */
export function AiAvatar() {
  const theme = useTheme();
  return (
    <View style={[styles.avatar, { backgroundColor: theme.accentSoft }]}>
      <Icon name="sparkles" size={15} color={theme.accent} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.one, maxWidth: '90%' },
  left: { alignSelf: 'flex-start' },
  right: { alignSelf: 'flex-end', maxWidth: '82%' },
  reply: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  replyBody: { flexShrink: 1, gap: Spacing.two },
  avatar: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  bubble: { paddingVertical: Spacing.two + 2, paddingHorizontal: Spacing.three, borderRadius: Radius.lg },
  ownerBubble: { borderBottomRightRadius: 6 },
  aiBubble: { borderTopLeftRadius: 6, borderWidth: 1 },
  body: { fontSize: 15, lineHeight: 22 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  card: { gap: Spacing.two, padding: Spacing.three, borderRadius: Radius.lg },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  bullet: { width: 5, height: 5, borderRadius: 3, marginTop: 8 },
  buttons: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
  grow: { flex: 1 },
  links: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginLeft: -12 },
});
