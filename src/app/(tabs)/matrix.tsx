import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { MonthCalendar } from '@/components/date-picker';
import { Icon, type IconName } from '@/components/icon';
import { ItemIcon } from '@/components/item-icon';
import { MatrixView } from '@/components/matrix-view';
import { ScreenHeader } from '@/components/screen-header';
import { Sheet } from '@/components/sheet';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { shortDay } from '@/lib/date-picker';
import { displayName } from '@/lib/list-icons';
import { localDay } from '@/lib/tasks';
import { type DayFilter, isDayFilter, type ListFilter, onDays, openCards } from '@/lib/views';
import { webOnly } from '@/lib/web-style';

// The last filters used, kept for this app run (the tab opens without params).
let lastList: ListFilter = 'all';
let lastDay: DayFilter = 'all';

function showList(list: ListFilter) {
  lastList = list;
  router.setParams({ list });
}

function showDay(day: DayFilter) {
  lastDay = day;
  router.setParams({ day });
}

const DAYS: { key: DayFilter; label: string }[] = [
  { key: 'all', label: 'Any day' },
  { key: 'today', label: 'Today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: 'week', label: 'Next 7 days' },
  { key: 'none', label: 'No date' },
];

/**
 * The Eisenhower matrix (S-08, FR-020), as its own tab like TickTick's: open tasks in four
 * fixed quadrants that scroll inside, dragged between them to change importance and urgency,
 * filtered by day (today and the next 7 days include overdue tasks) and by list.
 * Route: /matrix?day=all|today|tomorrow|week|none|<YYYY-MM-DD>&list=all|inbox|<list id>.
 */
export default function MatrixScreen() {
  const params = useLocalSearchParams<{ list?: string; day?: string }>();
  const { tasks, lists } = useTasks();
  const now = useNow();
  const today = localDay(now);
  const [picking, setPicking] = useState(false);
  const liveLists = useMemo(() => lists.filter((l) => !l.deletedAt).sort((a, b) => displayName(a.name).localeCompare(displayName(b.name))), [lists]);
  const wanted: ListFilter = typeof params.list === 'string' ? params.list : lastList;
  // A list deleted meanwhile falls back to every list.
  const filter: ListFilter = wanted === 'all' || wanted === 'inbox' || liveLists.some((l) => l.id === wanted) ? wanted : 'all';
  const day: DayFilter = isDayFilter(params.day) ? params.day : lastDay;
  const picked = DAYS.some((d) => d.key === day) ? null : day;
  const cards = useMemo(() => openCards(tasks, lists, filter).filter((c) => onDays(c.task, day, today)), [tasks, lists, filter, day, today]);

  return (
    <TaskScreen
      wide
      fill
      listId={filter !== 'all' && filter !== 'inbox' ? filter : null}
      header={
        <ScreenHeader title="Eisenhower matrix" kicker={`${cards.length} open ${cards.length === 1 ? 'task' : 'tasks'}`}>
          <FilterRow label="Day">
            {DAYS.map((d) => (
              <FilterChip key={d.key} label={d.label} selected={day === d.key} onPress={() => showDay(d.key)} />
            ))}
            <FilterChip label={picked ? shortDay(picked, today) : 'Pick a day'} icon="calendar" selected={picked !== null} onPress={() => setPicking(true)} />
          </FilterRow>
          <FilterRow label="List">
            <FilterChip label="All lists" selected={filter === 'all'} onPress={() => showList('all')} />
            <FilterChip label="Inbox" icon="inbox" selected={filter === 'inbox'} onPress={() => showList('inbox')} />
            {liveLists.map((l) => (
              <FilterChip key={l.id} label={displayName(l.name)} leading={<ItemIcon item={l} kind="list" size={14} />} selected={filter === l.id} onPress={() => showList(l.id)} />
            ))}
          </FilterRow>
          <Sheet visible={picking} onClose={() => setPicking(false)} title="Show tasks on" anchored width={340}>
            <MonthCalendar
              selected={picked}
              rangeStart={null}
              today={today}
              onPick={(next) => {
                setPicking(false);
                showDay(next);
              }}
            />
          </Sheet>
        </ScreenHeader>
      }>
      <MatrixView cards={cards} now={now} />
    </TaskScreen>
  );
}

/** A filter row that scrolls sideways under the screen's side padding, to its edges. */
function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bleed} contentContainerStyle={styles.filters}>
      <View role="radiogroup" aria-label={label} style={styles.filterRow}>
        {children}
      </View>
    </ScrollView>
  );
}

/** A filter: a small pill with an icon, ink when chosen. */
function FilterChip({ label, selected, onPress, icon, leading }: { label: string; selected: boolean; onPress: () => void; icon?: IconName; leading?: ReactNode }) {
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
      {leading}
      <ThemedText type="smallBold" style={{ color: selected ? theme.onInk : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bleed: {
    marginHorizontal: -20,
    marginTop: Spacing.two,
    flexGrow: 0,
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
    minHeight: 30,
    paddingHorizontal: Spacing.three - 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
});
