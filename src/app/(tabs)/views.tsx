import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { BoardView } from '@/components/board-view';
import { Choice, choiceStyles } from '@/components/choice';
import { MatrixView } from '@/components/matrix-view';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { boardColumns, type ListFilter, openCards } from '@/lib/views';

type ViewKey = 'calendar' | 'board' | 'matrix';
const VIEWS: { key: ViewKey; label: string }[] = [
  { key: 'calendar', label: 'Calendar' },
  { key: 'board', label: 'Board' },
  { key: 'matrix', label: 'Matrix' },
];

// The last view and list filter used, kept for this app run (the tab opens without params).
let lastView: ViewKey = 'matrix';
let lastList: ListFilter = 'all';

function viewOf(param: string | string[] | undefined): ViewKey {
  return VIEWS.some((v) => v.key === param) ? (param as ViewKey) : lastView;
}

function showView(view: ViewKey) {
  lastView = view;
  router.setParams({ view });
}

function showList(list: ListFilter) {
  lastList = list;
  router.setParams({ list });
}

/**
 * Views (S-08): Calendar, Board and Matrix behind one switcher, with a list filter shared by
 * the board and the matrix. Route: /views?view=matrix|board|calendar&list=all|inbox|<list id>.
 */
export default function ViewsScreen() {
  const params = useLocalSearchParams<{ view?: string; list?: string }>();
  const { tasks, lists } = useTasks();
  const now = useNow();
  const liveLists = useMemo(
    () => lists.filter((l) => !l.deletedAt).sort((a, b) => a.name.localeCompare(b.name)),
    [lists],
  );
  const view = viewOf(params.view);
  const wanted: ListFilter = typeof params.list === 'string' ? params.list : lastList;
  // A list deleted meanwhile falls back to every list.
  const filter: ListFilter = wanted === 'all' || wanted === 'inbox' || liveLists.some((l) => l.id === wanted) ? wanted : 'all';
  const cards = useMemo(() => (view === 'matrix' ? openCards(tasks, lists, filter) : []), [view, tasks, lists, filter]);
  const columns = useMemo(
    () => (view === 'board' ? boardColumns(tasks, lists, filter, now) : null),
    [view, tasks, lists, filter, now],
  );
  const filtered = view !== 'calendar';

  return (
    <TaskScreen
      listId={filter === 'all' || filter === 'inbox' ? null : filter}
      header={
        <ThemedView style={styles.header}>
          <ThemedText type="subtitle">Views</ThemedText>
          <View role="radiogroup" aria-label="View" style={choiceStyles.choices}>
            {VIEWS.map((v) => (
              <Choice key={v.key} label={v.label} selected={view === v.key} onPress={() => showView(v.key)} />
            ))}
          </View>
          {filtered ? (
            <View role="radiogroup" aria-label="List" style={choiceStyles.choices}>
              <Choice label="All lists" selected={filter === 'all'} onPress={() => showList('all')} />
              <Choice label="Inbox" selected={filter === 'inbox'} onPress={() => showList('inbox')} />
              {liveLists.map((l) => (
                <Choice key={l.id} label={l.name} selected={filter === l.id} onPress={() => showList(l.id)} />
              ))}
            </View>
          ) : null}
        </ThemedView>
      }>
      {view === 'matrix' ? (
        <MatrixView cards={cards} now={now} />
      ) : columns ? (
        <BoardView columns={columns} now={now} />
      ) : (
        <ThemedView type="backgroundElement" style={styles.soon}>
          <ThemedText type="smallBold">Calendar is coming soon</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            The board and the matrix are ready now.
          </ThemedText>
        </ThemedView>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  soon: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
