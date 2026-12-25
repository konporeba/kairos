import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { BoardView } from '@/components/board-view';
import { IconButton } from '@/components/button';
import { DueNow } from '@/components/due-now';
import { FollowUps } from '@/components/follow-ups';
import { Icon, type IconName } from '@/components/icon';
import { JobWarning } from '@/components/job-warning';
import { ItemEditor } from '@/components/item-editor';
import { SortList } from '@/components/list-editor';
import { ListNav } from '@/components/list-nav';
import { OpenTaskContext } from '@/components/open-task';
import { SearchResults } from '@/components/search-results';
import { EmptyState } from '@/components/section-header';
import { type MenuItem, MenuSheet, Sheet } from '@/components/sheet';
import { SkeletonRows } from '@/components/skeleton';
import { TaskDetail } from '@/components/task-detail';
import { TaskGroup } from '@/components/task-group';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { TrashList } from '@/components/trash-list';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { TimeZonePrompt } from '@/components/time-zone-prompt';
import { DetailBreakpoint, Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useEstimates } from '@/hooks/use-estimates';
import { useNow } from '@/hooks/use-now';
import { useStreak } from '@/hooks/use-streak';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { buildDayPlan, dayIsOver, needsApproval } from '@/lib/day-plan';
import { planFor } from '@/lib/day-plans';
import { readPref, writePref } from '@/lib/device-prefs';
import { queryWords } from '@/lib/search';
import {
  captureTarget,
  defaultGroup,
  GROUP_LABEL,
  type GroupBy,
  groupTasks,
  type ListRef,
  parseRef,
  refParam,
  refTitle,
  SORT_LABEL,
  type SortBy,
  tasksFor,
  trashOf,
  withSubtasks,
} from '@/lib/smart-lists';
import { wrapUpDue } from '@/lib/streak';
import { localDay } from '@/lib/tasks';
import { followUpsDue } from '@/lib/waiting';
import { reviewBanner } from '@/lib/weekly-review';
import { boardColumns, type ListFilter } from '@/lib/views';
import { webOnly } from '@/lib/web-style';

const PREFS = 'kairos-task-view';

type ViewPrefs = {
  /** Per list (its `?list=` value): how its tasks are grouped and sorted, and whether it shows as a board. */
  lists: Record<string, { groupBy?: GroupBy; sortBy?: SortBy; board?: boolean }>;
  showDone: boolean;
  details: boolean;
};

function readPrefs(): ViewPrefs {
  try {
    const parsed = JSON.parse(readPref(PREFS) ?? '{}') as Partial<ViewPrefs>;
    return { lists: parsed.lists ?? {}, showDone: parsed.showDone ?? true, details: parsed.details ?? true };
  } catch {
    return { lists: {}, showDone: true, details: true };
  }
}

// The list last open, for this app run (the tab opens without params after a tab switch).
let lastList: string | undefined;

function showList(ref: ListRef) {
  lastList = refParam(ref);
  router.setParams({ list: lastList });
}

/** A board needs a single place: All, Inbox or a list. */
function boardFilter(ref: ListRef): ListFilter | null {
  if (ref.kind === 'list') return ref.id;
  if (ref.kind === 'smart' && (ref.key === 'all' || ref.key === 'inbox')) return ref.key;
  return null;
}

/**
 * The Tasks tab, like TickTick's: one list at a time — a smart list (Today, Tomorrow, Next 7
 * days, Inbox, All, Waiting for, Completed), a list or a tag — picked from the list navigation
 * (a drawer on a phone, a column on a wide window). Tasks are grouped by date (or priority,
 * list, none), subtasks under their parent, completed ones folded at the bottom. The ⋯ menu
 * holds the view options, Sort with AI and Edit list. Today also shows what needs attention now
 * (reminders due, follow-ups, a failed job) and the AI day plan, one tap away.
 * Route: /?list=today|tomorrow|week|inbox|all|waiting|completed|list:<id>|tag:<id>.
 */
export default function TasksScreen() {
  const params = useLocalSearchParams<{ list?: string; wrapup?: string; task?: string }>();
  const width = useWindowDimensions().width;
  const wide = width >= WideBreakpoint;
  const { tasks, lists, tags, loaded } = useTasks();
  const now = useNow();

  // A wrap-up notification opens the day plan, where the wrap-up lives.
  useEffect(() => {
    if (params.wrapup === '1') router.replace({ pathname: '/plan', params: { wrapup: '1' } });
  }, [params.wrapup]);

  const wanted = typeof params.list === 'string' ? params.list : lastList;
  const ref = parseRef(wanted, lists, tags);
  const key = refParam(ref);
  const isToday = key === 'today';
  const pick = (next: ListRef) => {
    showList(next);
    setDrawer(false);
    setQuery('');
    setSearching(false);
  };

  const [prefs, setPrefs] = useState<ViewPrefs>(readPrefs);
  const savePrefs = (next: ViewPrefs) => {
    setPrefs(next);
    writePref(PREFS, JSON.stringify(next));
  };
  const listPrefs = prefs.lists[key] ?? {};
  const groupBy: GroupBy = listPrefs.groupBy ?? defaultGroup(ref);
  const sortBy: SortBy = listPrefs.sortBy ?? 'date';
  const isTrash = key === 'trash';
  const filter = boardFilter(ref);
  const board = !!listPrefs.board && filter !== null;
  const setListPref = (change: { groupBy?: GroupBy; sortBy?: SortBy; board?: boolean }) =>
    savePrefs({ ...prefs, lists: { ...prefs.lists, [key]: { ...listPrefs, ...change } } });

  const [drawer, setDrawer] = useState(false);
  const [followUpsOpen, setFollowUpsOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<'edit' | 'sort' | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [doneOpen, setDoneOpen] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());

  const { open, done } = useMemo(() => tasksFor(ref, tasks, lists, now), [ref, tasks, lists, now]);
  const sections = useMemo(
    () => groupTasks(open, groupBy, { now, lists, todayOnly: isToday && groupBy === 'date', days: key === 'week', sortBy }),
    [open, groupBy, now, lists, isToday, key, sortBy],
  );
  const trashCount = useMemo(() => (isTrash ? trashOf(tasks, now).length : 0), [isTrash, tasks, now]);
  const columns = useMemo(() => (board && filter ? boardColumns(tasks, lists, filter, now) : null), [board, filter, tasks, lists, now]);
  const title = refTitle(ref, lists, tags);
  const list = ref.kind === 'list' ? lists.find((l) => l.id === ref.id) : undefined;
  const tag = ref.kind === 'tag' ? tags.find((t) => t.id === ref.id && !t.deletedAt) : undefined;
  const target = captureTarget(ref);
  const showSearch = searching && queryWords(query).length > 0;

  const menuItems: (MenuItem | { key: string; heading: string })[] = isTrash ? [] : [
    { key: 'h-group', heading: 'Group by' },
    ...((key === 'waiting' ? ['person', 'date', 'priority', 'list', 'none'] : ['date', 'priority', 'list', 'none']) as GroupBy[]).map((g) => ({
      key: `group-${g}`,
      label: GROUP_LABEL[g],
      selected: groupBy === g && !board,
      onPress: () => setListPref({ groupBy: g, board: false }),
    })),
    ...(board
      ? []
      : [
          { key: 'h-sort', heading: 'Sort by' },
          ...(['date', 'priority', 'title'] as SortBy[]).map((by) => ({
            key: `sort-${by}`,
            label: SORT_LABEL[by],
            selected: sortBy === by,
            onPress: () => setListPref({ sortBy: by }),
          })),
        ]),
    { key: 'h-show', heading: 'Show' },
    ...(filter
      ? [{ key: 'board', label: board ? 'View as list' : 'View as board', icon: board ? ('list' as const) : ('board' as const), hint: board ? undefined : 'To do · Doing · Done', onPress: () => setListPref({ board: !board }) }]
      : []),
    {
      key: 'done',
      label: prefs.showDone ? 'Hide completed' : 'Show completed',
      icon: 'checkCircle' as const,
      onPress: () => savePrefs({ ...prefs, showDone: !prefs.showDone }),
    },
    {
      key: 'details',
      label: prefs.details ? 'Hide details' : 'Show details',
      hint: 'Tags, progress and notes under each title',
      icon: 'layers' as const,
      onPress: () => savePrefs({ ...prefs, details: !prefs.details }),
    },
    ...(open.length > 0 && ref.kind !== 'smart'
      ? [{ key: 'h-ai', heading: 'Kairos' }, { key: 'sort', label: 'Sort with AI', icon: 'sparkles' as const, hint: 'Lists, tags and priority for tasks you haven’t set', tone: 'accent' as const, onPress: () => setSheet('sort') }]
      : []),
    ...(ref.kind === 'smart' && (ref.key === 'inbox') && open.length > 0
      ? [{ key: 'h-ai', heading: 'Kairos' }, { key: 'sort', label: 'Sort with AI', icon: 'sparkles' as const, hint: 'Lists, tags and priority for tasks you haven’t set', tone: 'accent' as const, onPress: () => setSheet('sort') }]
      : []),
    ...(list ? [{ key: 'h-list', heading: 'List' }, { key: 'edit', label: 'Edit list', icon: 'pencil' as const, hint: 'Name, icon, colour, folder, delete', onPress: () => setSheet('edit') }] : []),
    ...(tag ? [{ key: 'h-tag', heading: 'Tag' }, { key: 'edit-tag', label: 'Edit tag', icon: 'pencil' as const, hint: 'Name, icon, colour, delete', onPress: () => setSheet('edit') }] : []),
  ];

  const header = (
    <View style={styles.header}>
      <View style={styles.bar}>
        {wide ? null : <IconButton icon="list" variant="outline" accessibilityLabel="Lists" accessibilityHint="Smart lists, your lists and tags" onPress={() => setDrawer(true)} />}
        <View style={styles.titleBox}>
          <ThemedText type="subtitle" role="heading" aria-level={1} numberOfLines={1} style={styles.title}>
            {title}
          </ThemedText>
          {open.length > 0 || trashCount > 0 ? (
            <ThemedText type="mono" themeColor="textTertiary" accessibilityLabel={isTrash ? `${trashCount} deleted` : `${open.length} open`}>
              {isTrash ? trashCount : open.length}
            </ThemedText>
          ) : null}
        </View>
        <IconButton
          icon={searching ? 'x' : 'search'}
          accessibilityLabel={searching ? 'Close search' : 'Search tasks'}
          onPress={() => {
            setSearching((v) => !v);
            setQuery('');
          }}
        />
        {isTrash ? null : (
          <IconButton icon="more" variant="outline" accessibilityLabel={`${title} options`} accessibilityHint="Group, sort, show completed, board, sort with AI" onPress={() => setMenu(true)} />
        )}
      </View>
      {searching ? <SearchField query={query} onChange={setQuery} /> : null}
    </View>
  );

  // TickTick's third column: on a wide window a tapped task opens beside the list (not on the board).
  const paned = width >= DetailBreakpoint && !board;
  const openId = paned && typeof params.task === 'string' ? params.task : null;
  const openInPane = (id: string) => router.setParams({ task: id });
  // Only while a task is open: with none, the list takes the whole width.
  const detail = openId ? <TaskDetail key={openId} id={openId} embedded onClose={() => router.setParams({ task: undefined })} onOpen={openInPane} /> : undefined;

  const screen = (
    <TaskScreen
      wide={board}
      listId={target.listId}
      tagIds={target.tagIds}
      dueTomorrow={target.dueTomorrow}
      capture={isTrash ? 'none' : wide ? 'top' : 'bottom'}
      capturePlaceholder={`Add a task to “${title}” — e.g. call Anna fri 3pm !!`}
      aside={wide ? <ListNav current={ref} onPick={pick} /> : undefined}
      detail={detail}
      header={header}>
      {showSearch ? (
        <SearchResults query={query} />
      ) : (
        <>
          {isToday ? (
            <View style={styles.cards}>
              <JobWarning />
              <TodayChips now={now} followUpsOpen={followUpsOpen} onFollowUps={() => setFollowUpsOpen((v) => !v)} />
              <TimeZonePrompt />
              <DueNow now={now} />
              {followUpsOpen ? <FollowUps now={now} /> : null}
            </View>
          ) : null}

          {!loaded ? (
            <SkeletonRows count={5} />
          ) : isTrash ? (
            <TrashList now={now} />
          ) : columns ? (
            <BoardView columns={columns} now={now} />
          ) : (
            <View style={styles.sections}>
              {sections.map((section) => {
                const isFolded = folded.has(section.key);
                return (
                  <View key={section.key} style={styles.section}>
                    {section.title ? (
                      <SectionToggle
                        title={section.title}
                        count={section.tasks.length}
                        open={!isFolded}
                        danger={section.tone === 'danger'}
                        onPress={() =>
                          setFolded((was) => {
                            const next = new Set(was);
                            if (next.has(section.key)) next.delete(section.key);
                            else next.add(section.key);
                            return next;
                          })
                        }
                      />
                    ) : null}
                    {isFolded ? null : (
                      <TaskGroup>
                        {withSubtasks(section.tasks).map(({ task, children }) => (
                          <View key={task.id}>
                            <TaskRow task={task} now={now} hideList={ref.kind === 'list'} details={prefs.details} />
                            {children.map((child) => (
                              <TaskRow key={child.id} task={child} now={now} hideList indent details={prefs.details} />
                            ))}
                          </View>
                        ))}
                      </TaskGroup>
                    )}
                  </View>
                );
              })}

              {open.length === 0 ? <Empty ref_={ref} title={title} /> : null}

              {prefs.showDone && done.length > 0 ? (
                <View style={styles.section}>
                  <SectionToggle title="Completed" count={done.length} open={doneOpen || key === 'completed'} onPress={() => setDoneOpen((v) => !v)} />
                  {doneOpen || key === 'completed' ? (
                    <TaskGroup>
                      {done.map((task) => (
                        <TaskRow key={task.id} task={task} now={now} hideList={ref.kind === 'list'} />
                      ))}
                    </TaskGroup>
                  ) : null}
                </View>
              ) : null}
            </View>
          )}
        </>
      )}

      <Sheet visible={drawer} onClose={() => setDrawer(false)} side="left" scroll={false}>
        <ListNav current={ref} onPick={pick} onLeave={() => setDrawer(false)} />
      </Sheet>
      <MenuSheet visible={menu} onClose={() => setMenu(false)} title={title} items={menuItems} />
      <Sheet visible={sheet === 'edit' && !!(list ?? tag)} onClose={() => setSheet(null)} title={list ? 'Edit list' : 'Edit tag'} anchored width={380}>
        {list ?? tag ? (
          <ItemEditor
            key={(list ?? tag)?.id}
            kind={list ? 'list' : 'tag'}
            item={(list ?? tag) as NonNullable<typeof list | typeof tag>}
            onDone={() => setSheet(null)}
            onDeleted={() => pick({ kind: 'smart', key: list ? 'inbox' : 'all' })}
          />
        ) : null}
      </Sheet>
      <Sheet visible={sheet === 'sort'} onClose={() => setSheet(null)} title="Sort with AI">
        <SortList taskIds={open.map((t) => t.id)} startConfirmed />
      </Sheet>
    </TaskScreen>
  );
  return paned ? <OpenTaskContext.Provider value={openInPane}>{screen}</OpenTaskContext.Provider> : screen;
}

/** A section's title and count; tapping folds it, like TickTick's groups. */
function SectionToggle({ title, count, open, danger = false, onPress }: { title: string; count: number; open: boolean; danger?: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-expanded={open}
      accessibilityLabel={`${title}, ${count}`}
      onPress={onPress}
      style={[styles.sectionHead, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={15} color={theme.textTertiary} />
      <ThemedText type="smallBold" style={{ color: danger ? theme.danger : theme.textSecondary }}>
        {title}
      </ThemedText>
      <ThemedText type="caption" themeColor="textTertiary">
        {count}
      </ThemedText>
    </Pressable>
  );
}

function Empty({ ref_, title }: { ref_: ListRef; title: string }) {
  const key = refParam(ref_);
  if (key === 'today') return <EmptyState icon="sunrise" title="Nothing for today" hint="Add a task below — dates, priority and lists in plain words." />;
  if (key === 'waiting') return <EmptyState icon="hourglass" title="Nobody owes you anything" hint={'Write "waiting for Anna" in a task, or set it in the task’s ⋯ menu.'} />;
  if (key === 'completed') return <EmptyState icon="checkCircle" title="Nothing completed in the last 7 days" />;
  return <EmptyState icon="inbox" title={`No open tasks in ${title}`} hint="Add one below." />;
}

type ChipTone = 'accent' | 'warning' | 'plain';

/** A small tappable pill at the top of Today. */
function Chip({ icon, label, tone, onPress, expanded, accessibilityHint }: { icon: IconName; label: string; tone: ChipTone; onPress: () => void; expanded?: boolean; accessibilityHint?: string }) {
  const theme = useTheme();
  const fg = tone === 'accent' ? theme.accent : tone === 'warning' ? theme.warning : theme.textSecondary;
  const bg = tone === 'accent' ? theme.accentSoft : tone === 'warning' ? theme.warningSoft : theme.backgroundElement;
  return (
    <Pressable
      role={expanded === undefined ? 'link' : 'button'}
      aria-expanded={expanded}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={(state) => [
        styles.chip,
        { backgroundColor: bg, borderColor: tone === 'plain' ? theme.border : 'transparent', opacity: state.pressed ? 0.8 : 1 },
        webOnly<ViewStyle>({ cursor: 'pointer' }),
      ]}>
      <Icon name={icon} size={15} color={fg} />
      <ThemedText type="smallBold" numberOfLines={1} style={{ color: fg }}>
        {label}
      </ThemedText>
      <Icon name={expanded === undefined ? 'chevronRight' : expanded ? 'chevronUp' : 'chevronDown'} size={14} color={fg} />
    </Pressable>
  );
}

/**
 * The day at a glance, in one row of chips above Today's tasks: the AI day plan (S-05: ready to
 * approve, time to wrap up, or approved), the weekly review when it is due (S-23), and follow-ups
 * that came due (S-11), which open their actions here.
 */
function TodayChips({ now, followUpsOpen, onFollowUps }: { now: Date; followUpsOpen: boolean; onFollowUps: () => void }) {
  const { tasks, meetings, dayPlans, settings, weeklyReviews } = useTasks();
  const estimates = useEstimates();
  const streak = useStreak(now);
  const date = localDay(now);
  const stored = useMemo(() => planFor(dayPlans, date), [dayPlans, date]);
  const plan = useMemo(() => buildDayPlan({ tasks, meetings, settings, plan: stored, now, estimates }), [tasks, meetings, settings, stored, now, estimates]);
  const review = useMemo(() => reviewBanner(now, settings, weeklyReviews), [now, settings, weeklyReviews]);
  const followUps = useMemo(() => followUpsDue(tasks, date), [tasks, date]);

  const planned = plan.slots.filter((s) => s.kind === 'task').length;
  const hasPlan = planned > 0 || plan.overflow.length > 0;
  const unapproved = hasPlan && needsApproval(plan, stored);
  const wrap = hasPlan && !stored?.wrappedAt && (dayIsOver(plan, now) || wrapUpDue(now, plan.hours.workEnd, streak));
  if (!hasPlan && !review && followUps.length === 0) return null;

  return (
    <View style={styles.chips}>
      {hasPlan ? (
        unapproved ? (
          <Chip icon="sparkles" tone="accent" label={`Day plan ready · ${planned} ${planned === 1 ? 'task' : 'tasks'}`} accessibilityHint="Review and approve the AI's plan" onPress={() => router.push('/plan')} />
        ) : wrap ? (
          <Chip icon="sunset" tone="accent" label="Wrap up the day" accessibilityHint="What's done, what moves to the next work day" onPress={() => router.push({ pathname: '/plan', params: { wrapup: '1' } })} />
        ) : (
          <Chip icon="sparkles" tone="plain" label={plan.overflow.length ? `Day plan · ${plan.overflow.length} don't fit` : 'Day plan'} accessibilityHint="See the timeline" onPress={() => router.push('/plan')} />
        )
      ) : null}
      {followUps.length > 0 ? (
        <Chip
          icon="hourglass"
          tone="warning"
          label={`${followUps.length} ${followUps.length === 1 ? 'follow-up' : 'follow-ups'}`}
          expanded={followUpsOpen}
          accessibilityHint="Someone owes you an update"
          onPress={onFollowUps}
        />
      ) : null}
      {review ? <Chip icon="undo" tone="plain" label="Weekly review" accessibilityHint="Review the week and plan the next" onPress={() => router.push('/weekly-review')} /> : null}
    </View>
  );
}

function SearchField({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const theme = useTheme();
  const shadows = useShadows();
  return (
    <View
      style={[
        styles.search,
        { backgroundColor: theme.backgroundElement, borderColor: theme.accent },
        webOnly<ViewStyle>({ boxShadow: shadows.focus }),
      ]}>
      <Icon name="search" size={18} color={theme.accent} />
      <ThemedTextInput
        bare
        value={query}
        onChangeText={onChange}
        placeholder="Search tasks, notes, people…"
        accessibilityLabel="Search tasks"
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        autoFocus
        style={styles.searchInput}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    gap: Spacing.two,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 40,
  },
  titleBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.two,
  },
  title: {
    flexShrink: 1,
  },
  cards: {
    gap: Spacing.three - 4,
    paddingBottom: Spacing.two,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    maxWidth: '100%',
    paddingHorizontal: Spacing.three - 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  sections: {
    gap: Spacing.three,
    paddingTop: Spacing.two,
  },
  section: {
    gap: Spacing.one + 2,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    minHeight: 30,
    alignSelf: 'flex-start',
    paddingRight: Spacing.two,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 46,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
  },
});
