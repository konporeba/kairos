import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { BoardView } from '@/components/board-view';
import { CalendarView } from '@/components/calendar-view';
import { Icon, type IconName } from '@/components/icon';
import { MatrixView } from '@/components/matrix-view';
import { ScreenHeader } from '@/components/screen-header';
import { Segmented } from '@/components/segmented';
import { TAG_SWATCH } from '@/components/tag-chip';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';
import { boardColumns, type ListFilter, openCards } from '@/lib/views';

type ViewKey = 'calendar' | 'board' | 'matrix';
const VIEWS: { key: ViewKey; label: string; icon: IconName }[] = [
  { key: 'calendar', label: 'Calendar', icon: 'calendar' },
  { key: 'board', label: 'Board', icon: 'board' },
  { key: 'matrix', label: 'Matrix', icon: 'matrix' },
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

  const theme = useTheme();
  const title = TITLES[view];

  return (
    <TaskScreen
      wide
      listId={filtered && filter !== 'all' && filter !== 'inbox' ? filter : null}
      header={
        <ScreenHeader title={title.title} marked={title.marked} kicker="Views">
          <Segmented
            segments={VIEWS.map((v) => ({ value: v.key, label: v.label, icon: v.icon }))}
            value={view}
            onChange={showView}
            accessibilityLabel="View"
            style={styles.switcher}
          />
          {filtered ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.filters}>
              <View role="radiogroup" aria-label="List" style={styles.filterRow}>
                <FilterChip label="All lists" selected={filter === 'all'} onPress={() => showList('all')} />
                <FilterChip label="Inbox" icon="inbox" selected={filter === 'inbox'} onPress={() => showList('inbox')} />
                {liveLists.map((l) => (
                  <FilterChip
                    key={l.id}
                    label={l.name}
                    dot={(l.colour && TAG_SWATCH[l.colour]) || theme.textTertiary}
                    selected={filter === l.id}
                    onPress={() => showList(l.id)}
                  />
                ))}
              </View>
            </ScrollView>
          ) : null}
        </ScreenHeader>
      }>
      {view === 'matrix' ? (
        <MatrixView cards={cards} now={now} />
      ) : columns ? (
        <BoardView columns={columns} now={now} />
      ) : (
        <CalendarView now={now} />
      )}
    </TaskScreen>
  );
}

/** A list filter: a small pill with the list's colour, ink when chosen. */
function FilterChip({ label, selected, onPress, dot, icon }: { label: string; selected: boolean; onPress: () => void; dot?: string; icon?: IconName }) {
  const theme = useTheme();
  return (
    <Pressable
      role="radio"
      aria-checked={selected}
      onPress={onPress}
      style={(state) => [
        styles.chip,
        {
          backgroundColor: selected ? theme.ink : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : theme.backgroundElement,
          borderColor: selected ? theme.ink : theme.border,
          transform: [{ scale: state.pressed ? 0.97 : 1 }],
        },
        webOnly<ViewStyle>({ transition: 'background-color 140ms ease, transform 120ms ease', cursor: 'pointer' }),
      ]}>
      {icon ? <Icon name={icon} size={14} color={selected ? theme.onInk : theme.textSecondary} /> : null}
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <ThemedText type="smallBold" style={{ color: selected ? theme.onInk : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const TITLES: Record<ViewKey, { title: string; marked: string }> = {
  calendar: { title: 'Your week, at a glance.', marked: 'at a glance.' },
  board: { title: 'Work, in motion.', marked: 'in motion.' },
  matrix: { title: 'What matters, first.', marked: 'first.' },
};

const styles = StyleSheet.create({
  switcher: {
    marginTop: Spacing.two,
  },
  // The filter row scrolls under the screen's side padding, to its edges.
  bleed: {
    marginHorizontal: -20,
    marginTop: Spacing.one,
  },
  filters: {
    paddingHorizontal: 20,
    paddingVertical: 2,
  },
  filterRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    paddingHorizontal: Spacing.three - 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
