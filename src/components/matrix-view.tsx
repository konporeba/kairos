import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { CheckCircle } from '@/components/check-circle';
import { DragArea, DraggableCard, useDropTarget, useJustDragged } from '@/components/draggable-card';
import { Icon } from '@/components/icon';
import { useOpenTask } from '@/components/open-task';
import { QUADRANT_SHORT } from '@/components/pill';
import { MenuSheet } from '@/components/sheet';
import { openTaskMenu } from '@/components/task-menu';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useContextMenu } from '@/hooks/use-context-menu';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { QUADRANT_LABEL, type Quadrant } from '@/lib/priority';
import { formatDue, type PendingTask } from '@/lib/tasks';
import { byQuadrant, type Card, quadrantFields } from '@/lib/views';
import { webOnly } from '@/lib/web-style';

/** Window width from which views lay out side by side (board columns, drag between quadrants). */
export const WIDE = 768;

const QUADRANTS = [1, 2, 3, 4] as const;

/** A task in a quadrant, like a TickTick matrix row: tick, title, and its date below. */
function MatrixRow({ card, quadrant, now, compact, onMenu }: { card: Card<PendingTask>; quadrant: Quadrant; now: Date; compact: boolean; onMenu: () => void }) {
  const theme = useTheme();
  const openTask = useOpenTask();
  const completeTask = useCompleteTask();
  const justDragged = useJustDragged();
  const ref = useContextMenu(onMenu);
  const { task, subtasks } = card;
  const due = formatDue(task, now);
  return (
    <DraggableCard id={task.id}>
      <View style={[styles.row, { borderBottomColor: theme.border, backgroundColor: theme.backgroundElement }]}>
        <View style={styles.check}>
          <CheckCircle done={false} quadrant={quadrant} size={compact ? 18 : 20} accessibilityLabel={`Complete "${task.title}"`} onPress={() => void completeTask(task, true)} />
        </View>
        <Pressable
          ref={ref}
          role="link"
          accessibilityHint="Opens the task. Long-press to move it to another quadrant"
          onPress={() => !justDragged() && openTask(task.id)}
          onLongPress={onMenu}
          style={(state) => [
            styles.rowBody,
            { backgroundColor: (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent' },
            webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease' }),
          ]}>
          <ThemedText numberOfLines={2} style={[styles.title, compact && styles.titleCompact]}>
            {task.title}
          </ThemedText>
          {due || subtasks.total > 0 || task.pending ? (
            <View style={styles.meta}>
              {due ? (
                <ThemedText type="caption" style={{ color: due.overdue ? theme.danger : theme.textSecondary }}>
                  {due.label}
                </ThemedText>
              ) : null}
              {subtasks.total > 0 ? (
                <View style={styles.metaItem}>
                  <Icon name="subtask" size={12} color={theme.textTertiary} />
                  <ThemedText type="caption" themeColor="textTertiary">
                    {subtasks.done}/{subtasks.total}
                  </ThemedText>
                </View>
              ) : null}
              {task.pending ? (
                <View accessibilityLabel="Not synced yet">
                  <Icon name="cloud" size={12} color={theme.textTertiary} />
                </View>
              ) : null}
            </View>
          ) : null}
        </Pressable>
      </View>
    </DraggableCard>
  );
}

function QuadrantBox({
  q,
  cards,
  now,
  compact,
  drag,
  onMenu,
}: {
  q: Quadrant;
  cards: Card<PendingTask>[];
  now: Date;
  compact: boolean;
  drag: boolean;
  onMenu: (task: PendingTask, q: Quadrant) => void;
}) {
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
        { backgroundColor: theme.backgroundElement, borderColor: over ? c.fg : theme.border },
        webOnly<ViewStyle>({ transition: 'border-color 140ms ease', borderStyle: over ? 'dashed' : 'solid' }),
      ]}>
      <View style={[styles.heading, { backgroundColor: c.soft }]}>
        <ThemedText type="mono" style={[styles.badge, { color: c.fg }]}>
          Q{q}
        </ThemedText>
        <View style={styles.flex}>
          <ThemedText type="smallBold" numberOfLines={1} style={{ color: c.fg }}>
            {QUADRANT_SHORT[q]}
          </ThemedText>
          {compact ? null : (
            <ThemedText type="caption" numberOfLines={1} themeColor="textSecondary">
              {QUADRANT_LABEL[q]}
            </ThemedText>
          )}
        </View>
        <ThemedText type="smallBold" style={[styles.count, { color: c.fg }]}>
          {cards.length}
        </ThemedText>
      </View>
      <ScrollView style={styles.flex} contentContainerStyle={styles.list}>
        {cards.length === 0 ? (
          <ThemedText type="small" themeColor="textTertiary" style={styles.empty}>
            {q === 4 ? 'Nothing to drop — nice.' : drag ? 'Nothing here · drag a task in' : 'Nothing here'}
          </ThemedText>
        ) : (
          cards.map((card) => <MatrixRow key={card.task.id} card={card} quadrant={q} now={now} compact={compact} onMenu={() => onMenu(card.task, q)} />)
        )}
      </ScrollView>
    </View>
  );
}

/**
 * The Eisenhower matrix (S-08) as TickTick lays it out: four fixed squares, 2×2 on every screen,
 * each scrolling inside, so the whole matrix stays in view. On a wide window a task drags between
 * quadrants; anywhere, right-click or long-press moves it (setting importance and urgency as the
 * owner's own marks) or opens its other actions. Give it a parent with a height (`TaskScreen fill`).
 */
export function MatrixView({ cards, now }: { cards: Card<PendingTask>[]; now: Date }) {
  const theme = useTheme();
  const { update } = useTasks();
  const width = useWindowDimensions().width;
  const drag = width >= WIDE;
  const compact = width < 520;
  const groups = byQuadrant(cards, now);
  const [menuFor, setMenuFor] = useState<{ task: PendingTask; q: Quadrant } | null>(null);
  // A drop applies the same change as the menu's move (wide screens only).
  const onDrop = (taskId: string, target: string) => {
    const q = Number(target) as Quadrant;
    if (groups[q].some((c) => c.task.id === taskId)) return;
    void update(taskId, quadrantFields(q));
  };
  return (
    <DragArea enabled={drag} onDrop={onDrop}>
      <View style={styles.grid}>
        {[0, 2].map((first) => (
          <View key={first} style={styles.gridRow}>
            {QUADRANTS.slice(first, first + 2).map((q) => (
              <QuadrantBox key={q} q={q} cards={groups[q]} now={now} compact={compact} drag={drag} onMenu={(task, at) => setMenuFor({ task, q: at })} />
            ))}
          </View>
        ))}
      </View>
      <MenuSheet
        visible={menuFor !== null}
        onClose={() => setMenuFor(null)}
        title={menuFor?.task.title}
        items={
          menuFor === null
            ? []
            : [
                ...QUADRANTS.filter((q) => q !== menuFor.q).map((q) => ({
                  key: `q${q}`,
                  label: `Move to Q${q} · ${QUADRANT_SHORT[q]}`,
                  hint: QUADRANT_LABEL[q],
                  icon: 'flag' as const,
                  iconColour: quadrantColours(theme, q).fg,
                  onPress: () => void update(menuFor.task.id, quadrantFields(q)),
                })),
                { key: 'more', label: 'More actions', hint: 'Date, list, tags, duplicate, delete', icon: 'more' as const, onPress: () => openTaskMenu(menuFor.task.id) },
              ]
        }
      />
    </DragArea>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  grid: {
    flex: 1,
    gap: Spacing.two,
    minHeight: 420,
  },
  gridRow: {
    flex: 1,
    flexDirection: 'row',
    gap: Spacing.two,
  },
  quadrant: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    borderWidth: 1,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.two,
  },
  badge: {
    fontWeight: 700,
    fontSize: 12,
  },
  count: {
    fontVariant: ['tabular-nums'],
  },
  list: {
    paddingVertical: Spacing.one,
  },
  empty: {
    textAlign: 'center',
    paddingVertical: Spacing.four,
    paddingHorizontal: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  check: {
    paddingLeft: Spacing.two,
    paddingTop: 9,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingVertical: Spacing.two,
    paddingLeft: Spacing.two,
    paddingRight: Spacing.two + 2,
  },
  title: {
    fontSize: 14,
    lineHeight: 19,
  },
  titleCompact: {
    fontSize: 13,
    lineHeight: 17,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
});
