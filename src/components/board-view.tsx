import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { type LayoutChangeEvent, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { DragArea, DraggableCard, useDropTarget, useJustDragged } from '@/components/draggable-card';
import { Icon, type IconName } from '@/components/icon';
import { WIDE } from '@/components/matrix-view';
import { QuadrantBadge } from '@/components/pill';
import { Segmented } from '@/components/segmented';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';
import { quadrantOf } from '@/lib/priority';
import { formatDue, type PendingTask } from '@/lib/tasks';
import type { BoardColumns, Card } from '@/lib/views';

type Column = 'todo' | 'doing' | 'done';
const COLUMNS: { key: Column; label: string; icon: IconName }[] = [
  { key: 'todo', label: 'To do', icon: 'circle' },
  { key: 'doing', label: 'Doing', icon: 'play' },
  { key: 'done', label: 'Done', icon: 'checkCircle' },
];

/** Moves a card: between To do and Doing by status; to Done completes it; out of Done reopens it. */
function useMoveCard() {
  const { update } = useTasks();
  const completeTask = useCompleteTask();
  return (task: PendingTask, from: Column, to: Column) => {
    if (to === 'done') return void completeTask(task, true);
    if (from === 'done') return void update(task.id, { completed_at: null, board_status: to });
    return void update(task.id, { board_status: to });
  };
}

function BoardCard({ card, column, now }: { card: Card<PendingTask>; column: Column; now: Date }) {
  const theme = useTheme();
  const shadows = useShadows();
  const move = useMoveCard();
  const justDragged = useJustDragged();
  const { task, subtasks } = card;
  const due = column === 'done' ? null : formatDue(task, now);
  const { quadrant } = quadrantOf(task, now);
  const q = quadrantColours(theme, quadrant);
  const done = column === 'done';
  return (
    <DraggableCard id={task.id}>
      <View
        style={[
          styles.card,
          { backgroundColor: theme.backgroundElement, borderColor: theme.border, opacity: done ? 0.75 : 1 },
          webOnly<ViewStyle>({ boxShadow: shadows.card }),
        ]}>
        <View style={[styles.stripe, { backgroundColor: done ? theme.success : q.fg }]} />
        <View style={styles.cardBody}>
          <Pressable
            role="link"
            accessibilityHint="Opens the task to edit it"
            onPress={() => !justDragged() && router.push({ pathname: '/task/[id]', params: { id: task.id } })}
            style={webOnly<ViewStyle>({ cursor: 'pointer' })}>
            <ThemedText style={[styles.title, done ? { color: theme.textSecondary, textDecorationLine: 'line-through' } : null]}>
              {task.title}
            </ThemedText>
          </Pressable>
          <View style={styles.meta}>
            {done ? null : <QuadrantBadge quadrant={quadrant} />}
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
          <View style={styles.moves}>
            {COLUMNS.filter((c) => c.key !== column).map((c) => (
              <Pressable
                key={c.key}
                role="button"
                accessibilityLabel={`Move "${task.title}" to ${c.label}`}
                onPress={() => move(task, column, c.key)}
                hitSlop={4}
                style={(state) => [
                  styles.move,
                  {
                    borderColor: theme.border,
                    backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? theme.backgroundSelected : 'transparent',
                  },
                  webOnly<ViewStyle>({ transition: 'background-color 120ms ease', cursor: 'pointer' }),
                ]}>
                <Icon name={c.icon} size={12} color={c.key === 'done' ? theme.success : theme.textSecondary} />
                <ThemedText type="caption" themeColor="textSecondary">
                  {c.label}
                </ThemedText>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </DraggableCard>
  );
}

function BoardColumn({ column, cards, now, width }: { column: (typeof COLUMNS)[number]; cards: Card<PendingTask>[]; now: Date; width?: number }) {
  const theme = useTheme();
  const { ref, over } = useDropTarget(column.key);
  return (
    <View
      ref={ref}
      role="region"
      aria-label={`${column.label}, ${cards.length}`}
      style={[
        styles.column,
        width ? { width } : styles.columnWide,
        { backgroundColor: theme.backgroundSelected, borderColor: over ? theme.accent : 'transparent' },
        webOnly<ViewStyle>({ borderStyle: over ? 'dashed' : 'solid', transition: 'border-color 140ms ease' }),
      ]}>
      <View style={styles.heading}>
        <Icon name={column.icon} size={16} color={column.key === 'done' ? theme.success : column.key === 'doing' ? theme.accent : theme.textSecondary} />
        <ThemedText type="headline" style={styles.flex}>
          {column.label}
        </ThemedText>
        <View style={[styles.count, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="mono" themeColor="textSecondary">
            {cards.length}
          </ThemedText>
        </View>
      </View>
      {column.key === 'done' ? (
        <ThemedText type="caption" themeColor="textSecondary" style={styles.note}>
          Completed in the last 7 days
        </ThemedText>
      ) : null}
      {cards.length === 0 ? (
        <View style={[styles.empty, { borderColor: theme.border }]}>
          <ThemedText type="small" themeColor="textTertiary">
            {column.key === 'doing' ? 'Nothing in progress' : 'Nothing here'}
          </ThemedText>
        </View>
      ) : (
        cards.map((card) => <BoardCard key={card.task.id} card={card} column={column.key} now={now} />)
      )}
    </View>
  );
}

/**
 * The Kanban board (S-08): To do, Doing and Done. Side by side on a wide window; on a phone the
 * columns are pages to swipe between (or pick above). Chips move a card (see `useMoveCard`).
 */
export function BoardView({ columns, now }: { columns: BoardColumns<PendingTask>; now: Date }) {
  const wide = useWindowDimensions().width >= WIDE;
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const pager = useRef<ScrollViewInstance>(null);
  // The page a tab tap is scrolling to: until it is reached, the scroll does not change the tab.
  const target = useRef<number | null>(null);
  const pageRef = useRef(0);
  const move = useMoveCard();
  const select = (i: number) => {
    pageRef.current = i;
    setPage(i);
  };
  // After a width change (rotation), keep the chosen page in view.
  useEffect(() => {
    if (width > 0) pager.current?.scrollTo({ x: pageRef.current * width, animated: false });
  }, [width]);

  if (wide) {
    // A drop applies the same change as the column's chip.
    const onDrop = (taskId: string, target: string) => {
      const from = COLUMNS.find((c) => columns[c.key].some((card) => card.task.id === taskId))?.key;
      const to = COLUMNS.find((c) => c.key === target)?.key;
      const card = from ? columns[from].find((c) => c.task.id === taskId) : undefined;
      if (!from || !to || !card || from === to) return;
      move(card.task, from, to);
    };
    return (
      <DragArea enabled onDrop={onDrop}>
        <View style={styles.row}>
          {COLUMNS.map((c) => (
            <BoardColumn key={c.key} column={c} cards={columns[c.key]} now={now} />
          ))}
        </View>
      </DragArea>
    );
  }

  const show = (i: number) => {
    target.current = i;
    select(i);
    pager.current?.scrollTo({ x: i * width, animated: true });
  };
  const scrolledTo = (x: number) => {
    if (target.current !== null) {
      if (Math.abs(x - target.current * width) < 2) target.current = null;
      return;
    }
    const next = Math.round(x / width);
    if (next !== pageRef.current) select(next);
  };
  return (
    <View style={styles.pages} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
      <Segmented
        size="sm"
        accessibilityLabel="Column"
        segments={COLUMNS.map((c, i) => ({ value: String(i), label: `${c.label} · ${columns[c.key].length}`, icon: c.icon }))}
        value={String(page)}
        onChange={(v) => show(Number(v))}
      />
      {width > 0 ? (
        <ScrollView
          ref={pager}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onMomentumScrollEnd={(e) => {
            target.current = null;
            scrolledTo(e.nativeEvent.contentOffset.x);
          }}
          onScroll={(e) => scrolledTo(e.nativeEvent.contentOffset.x)}>
          {COLUMNS.map((c) => (
            <BoardColumn key={c.key} column={c} cards={columns[c.key]} now={now} width={width} />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three - 4,
  },
  pages: {
    gap: Spacing.three - 4,
  },
  column: {
    gap: Spacing.two,
    padding: Spacing.two + 2,
    borderWidth: 1.5,
    borderRadius: Radius.xl,
  },
  columnWide: {
    flex: 1,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.one,
    paddingVertical: Spacing.one,
  },
  count: {
    minWidth: 28,
    height: 24,
    paddingHorizontal: 8,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  note: {
    paddingHorizontal: Spacing.one,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: Spacing.four,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  card: {
    flexDirection: 'row',
    borderRadius: Radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  stripe: {
    width: 4,
  },
  cardBody: {
    flex: 1,
    gap: Spacing.two,
    padding: Spacing.three - 4,
  },
  title: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: 500,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two + 2,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  moves: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  move: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.pill,
  },
});
