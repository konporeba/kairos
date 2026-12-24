import { router } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { DragArea, DraggableCard, useDropTarget, useJustDragged } from '@/components/draggable-card';
import { Icon } from '@/components/icon';
import { QUADRANT_SHORT } from '@/components/pill';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';
import { QUADRANT_LABEL, type Quadrant } from '@/lib/priority';
import { formatDue, type PendingTask } from '@/lib/tasks';
import { byQuadrant, type Card, quadrantFields } from '@/lib/views';

/** Window width from which views lay out side by side (matrix 2×2, board columns, drag). */
export const WIDE = 768;

const QUADRANTS = [1, 2, 3, 4] as const;

function MatrixCard({ card, quadrant, now }: { card: Card<PendingTask>; quadrant: Quadrant; now: Date }) {
  const theme = useTheme();
  const shadows = useShadows();
  const { update } = useTasks();
  const justDragged = useJustDragged();
  const { task, subtasks } = card;
  const due = formatDue(task, now);
  return (
    <DraggableCard id={task.id}>
      <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }, webOnly<ViewStyle>({ boxShadow: shadows.card })]}>
        <Pressable
          role="link"
          accessibilityHint="Opens the task to edit it"
          onPress={() => !justDragged() && router.push({ pathname: '/task/[id]', params: { id: task.id } })}
          style={webOnly<ViewStyle>({ cursor: 'pointer' })}>
          <ThemedText style={styles.title}>{task.title}</ThemedText>
        </Pressable>
        {due || subtasks.total > 0 || task.pending ? (
          <View style={styles.meta}>
            {due ? (
              <View style={styles.metaItem}>
                <Icon name={due.overdue ? 'alert' : 'calendar'} size={13} color={due.overdue ? theme.danger : theme.textSecondary} />
                <ThemedText type="caption" style={{ color: due.overdue ? theme.danger : theme.textSecondary }}>
                  {due.overdue ? `Overdue · ${due.label}` : due.label}
                </ThemedText>
              </View>
            ) : null}
            {subtasks.total > 0 ? (
              <View style={styles.metaItem}>
                <Icon name="subtask" size={13} color={theme.textSecondary} />
                <ThemedText type="caption" themeColor="textSecondary">
                  {subtasks.done}/{subtasks.total}
                </ThemedText>
              </View>
            ) : null}
            {task.pending ? (
              <View style={styles.metaItem} accessibilityLabel="Not synced yet">
                <Icon name="cloud" size={13} color={theme.textTertiary} />
                <ThemedText type="caption" themeColor="textTertiary">
                  Not synced
                </ThemedText>
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={styles.moves}>
          <ThemedText type="kicker" themeColor="textTertiary" style={styles.moveLabel}>
            Move
          </ThemedText>
          {QUADRANTS.filter((q) => q !== quadrant).map((q) => {
            const c = quadrantColours(theme, q);
            return (
              <Pressable
                key={q}
                role="button"
                accessibilityLabel={`Move "${task.title}" to ${QUADRANT_LABEL[q]}`}
                onPress={() => void update(task.id, quadrantFields(q))}
                hitSlop={4}
                style={(state) => [
                  styles.move,
                  { backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? c.soft : 'transparent', borderColor: c.soft },
                  webOnly<ViewStyle>({ transition: 'background-color 120ms ease', cursor: 'pointer' }),
                ]}>
                <ThemedText type="mono" style={[styles.moveText, { color: c.fg }]}>
                  Q{q}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>
    </DraggableCard>
  );
}

function QuadrantBox({ q, cards, wide, now }: { q: Quadrant; cards: Card<PendingTask>[]; wide: boolean; now: Date }) {
  const theme = useTheme();
  const c = quadrantColours(theme, q);
  const { ref, over } = useDropTarget(String(q));
  return (
    <View
      ref={ref}
      role="region"
      aria-label={`Q${q} ${QUADRANT_LABEL[q]}, ${cards.length}`}
      style={[
        styles.quadrant,
        wide && styles.quadrantWide,
        { backgroundColor: c.soft, borderColor: over ? c.fg : 'transparent' },
        webOnly<ViewStyle>({ transition: 'border-color 140ms ease', borderStyle: over ? 'dashed' : 'solid' }),
      ]}>
      <View style={styles.heading}>
        <View style={[styles.badge, { backgroundColor: c.fg }]}>
          <ThemedText type="mono" style={[styles.badgeText, { color: theme.backgroundElement }]}>
            Q{q}
          </ThemedText>
        </View>
        <View style={styles.flex}>
          <ThemedText type="headline" style={{ color: c.fg }}>
            {QUADRANT_SHORT[q]}
          </ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            {QUADRANT_LABEL[q]}
          </ThemedText>
        </View>
        <ThemedText type="headline" style={[styles.count, { color: c.fg }]}>
          {cards.length}
        </ThemedText>
      </View>
      {cards.length === 0 ? (
        <View style={[styles.empty, { borderColor: c.fg }]}>
          <ThemedText type="small" themeColor="textSecondary">
            {q === 4 ? 'Nothing to drop — nice.' : wide ? 'Nothing here · drag a card in' : 'Nothing here'}
          </ThemedText>
        </View>
      ) : (
        cards.map((card) => <MatrixCard key={card.task.id} card={card} quadrant={q} now={now} />)
      )}
    </View>
  );
}

/**
 * The Eisenhower matrix (S-08): open cards in their quadrants, 2×2 on a wide window and stacked
 * on a phone. Chips move a card by setting importance and urgency as the owner's own marks.
 */
export function MatrixView({ cards, now }: { cards: Card<PendingTask>[]; now: Date }) {
  const { update } = useTasks();
  const wide = useWindowDimensions().width >= WIDE;
  const groups = byQuadrant(cards, now);
  // A drop applies the same change as the quadrant's chip (wide screens only).
  const onDrop = (taskId: string, target: string) => {
    const q = Number(target) as Quadrant;
    if (groups[q].some((c) => c.task.id === taskId)) return;
    void update(taskId, quadrantFields(q));
  };
  return (
    <DragArea enabled={wide} onDrop={onDrop}>
      <View style={[styles.grid, wide && styles.gridWide]}>
        {QUADRANTS.map((q) => (
          <QuadrantBox key={q} q={q} cards={groups[q]} wide={wide} now={now} />
        ))}
      </View>
    </DragArea>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  grid: {
    gap: Spacing.three - 4,
  },
  gridWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  quadrant: {
    gap: Spacing.two,
    padding: Spacing.three - 4,
    borderWidth: 1.5,
    borderRadius: Radius.xl,
  },
  quadrantWide: {
    flexBasis: '48%',
    flexGrow: 1,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.one,
    paddingBottom: Spacing.one,
  },
  badge: {
    width: 34,
    height: 34,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontWeight: 700,
    fontSize: 12,
  },
  count: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: 700,
    fontVariant: ['tabular-nums'],
  },
  empty: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    opacity: 0.7,
  },
  card: {
    gap: Spacing.two,
    padding: Spacing.three - 4,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  title: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: 500,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three - 4,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  moves: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  moveLabel: {
    fontSize: 10,
    marginRight: 2,
  },
  move: {
    minWidth: 34,
    height: 24,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderRadius: Radius.pill,
  },
  moveText: {
    fontSize: 11,
    fontWeight: 700,
  },
});
