import { router } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { QUADRANT_LABEL, type Quadrant } from '@/lib/priority';
import { formatDue, type PendingTask } from '@/lib/tasks';
import { byQuadrant, type Card, quadrantFields } from '@/lib/views';

/** Window width from which views lay out side by side (matrix 2×2, board columns, drag). */
export const WIDE = 768;

const QUADRANTS = [1, 2, 3, 4] as const;

function MatrixCard({ card, quadrant, now }: { card: Card<PendingTask>; quadrant: Quadrant; now: Date }) {
  const theme = useTheme();
  const { update } = useTasks();
  const { task, subtasks } = card;
  const due = formatDue(task, now);
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <Pressable
        role="link"
        accessibilityHint="Opens the task to edit it"
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}>
        <ThemedText>{task.title}</ThemedText>
      </Pressable>
      {due || subtasks.total > 0 || task.pending ? (
        <View style={styles.meta}>
          {due ? (
            <ThemedText
              type="small"
              themeColor={due.overdue ? undefined : 'textSecondary'}
              style={due.overdue ? { color: theme.accent } : undefined}>
              {due.overdue ? `Overdue · ${due.label}` : due.label}
            </ThemedText>
          ) : null}
          {subtasks.total > 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              {subtasks.done}/{subtasks.total} subtasks
            </ThemedText>
          ) : null}
          {task.pending ? (
            <ThemedText type="small" themeColor="textSecondary" accessibilityLabel="Not synced yet">
              ○ Not synced
            </ThemedText>
          ) : null}
        </View>
      ) : null}
      <View style={styles.chips}>
        {QUADRANTS.filter((q) => q !== quadrant).map((q) => (
          <Pressable
            key={q}
            role="button"
            accessibilityLabel={`Move "${task.title}" to ${QUADRANT_LABEL[q]}`}
            onPress={() => void update(task.id, quadrantFields(q))}
            style={[styles.chip, { borderColor: theme.backgroundSelected }]}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              → Q{q}
            </ThemedText>
          </Pressable>
        ))}
      </View>
    </ThemedView>
  );
}

/**
 * The Eisenhower matrix (S-08): open cards in their quadrants, 2×2 on a wide window and stacked
 * on a phone. Chips move a card by setting importance and urgency as the owner's own marks.
 */
export function MatrixView({ cards, now }: { cards: Card<PendingTask>[]; now: Date }) {
  const theme = useTheme();
  const wide = useWindowDimensions().width >= WIDE;
  const groups = byQuadrant(cards, now);
  return (
    <View style={[styles.grid, wide && styles.gridWide]}>
      {QUADRANTS.map((q) => (
        <View
          key={q}
          role="region"
          aria-label={`Q${q} ${QUADRANT_LABEL[q]}, ${groups[q].length}`}
          style={[styles.quadrant, wide && styles.quadrantWide, { borderColor: theme.backgroundSelected }]}>
          <View style={styles.heading}>
            <ThemedText type="smallBold">
              Q{q} · {QUADRANT_LABEL[q]}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {groups[q].length}
            </ThemedText>
          </View>
          {groups[q].length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              Nothing here
            </ThemedText>
          ) : (
            groups[q].map((card) => <MatrixCard key={card.task.id} card={card} quadrant={q} now={now} />)
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    gap: Spacing.three,
  },
  gridWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  quadrant: {
    gap: Spacing.two,
    padding: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.three,
  },
  quadrantWide: {
    flexBasis: '48%',
    flexGrow: 1,
  },
  heading: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  card: {
    gap: Spacing.one,
    padding: Spacing.two,
    borderRadius: Spacing.two,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  chip: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderWidth: 1,
    borderRadius: 999,
  },
});
