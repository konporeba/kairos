import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { type LayoutChangeEvent, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { DragArea, DraggableCard, useDropTarget, useJustDragged } from '@/components/draggable-card';
import { WIDE } from '@/components/matrix-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { quadrantOf } from '@/lib/priority';
import { formatDue, type PendingTask } from '@/lib/tasks';
import type { BoardColumns, Card } from '@/lib/views';

type Column = 'todo' | 'doing' | 'done';
const COLUMNS: { key: Column; label: string }[] = [
  { key: 'todo', label: 'To do' },
  { key: 'doing', label: 'Doing' },
  { key: 'done', label: 'Done' },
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
  const move = useMoveCard();
  const justDragged = useJustDragged();
  const { task, subtasks } = card;
  const due = column === 'done' ? null : formatDue(task, now);
  const { quadrant } = quadrantOf(task, now);
  return (
    <DraggableCard id={task.id}>
      <ThemedView type="backgroundElement" style={styles.card}>
        <Pressable
          role="link"
          accessibilityHint="Opens the task to edit it"
          onPress={() => !justDragged() && router.push({ pathname: '/task/[id]', params: { id: task.id } })}>
          <ThemedText style={column === 'done' ? { color: theme.textSecondary, textDecorationLine: 'line-through' } : undefined}>
            {task.title}
          </ThemedText>
        </Pressable>
        <View style={styles.meta}>
          {column !== 'done' ? (
            <ThemedText type="small" themeColor="textSecondary">
              Q{quadrant}
            </ThemedText>
          ) : null}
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
        <View style={styles.chips}>
          {COLUMNS.filter((c) => c.key !== column).map((c) => (
            <Pressable
              key={c.key}
              role="button"
              accessibilityLabel={`Move "${task.title}" to ${c.label}`}
              onPress={() => move(task, column, c.key)}
              style={[styles.chip, { borderColor: theme.backgroundSelected }]}>
              <ThemedText type="small" style={{ color: theme.accent }}>
                → {c.label}
              </ThemedText>
            </Pressable>
          ))}
        </View>
      </ThemedView>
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
      style={[styles.column, width ? { width } : styles.columnWide, { borderColor: over ? theme.accent : theme.backgroundSelected }]}>
      <View style={styles.heading}>
        <ThemedText type="smallBold">{column.label}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {cards.length}
        </ThemedText>
      </View>
      {column.key === 'done' ? (
        <ThemedText type="small" themeColor="textSecondary">
          Completed in the last 7 days
        </ThemedText>
      ) : null}
      {cards.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Nothing here
        </ThemedText>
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
      <View role="radiogroup" aria-label="Column" style={choiceStyles.choices}>
        {COLUMNS.map((c, i) => (
          <Choice key={c.key} label={`${c.label} ${columns[c.key].length}`} selected={page === i} onPress={() => show(i)} />
        ))}
      </View>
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
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  pages: {
    gap: Spacing.two,
  },
  column: {
    gap: Spacing.two,
    padding: Spacing.two,
    borderWidth: 1,
    borderRadius: Spacing.three,
  },
  columnWide: {
    flex: 1,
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
