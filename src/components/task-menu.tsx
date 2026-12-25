import { useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { DatePicker } from '@/components/date-picker';
import { Icon, type IconName } from '@/components/icon';
import { useOpenTask } from '@/components/open-task';
import { MenuRows, Sheet } from '@/components/sheet';
import { TagChip } from '@/components/tag-chip';
import { ThemedText } from '@/components/themed-text';
import { showActions, showUndo } from '@/components/undo-toast';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { copyText } from '@/lib/copy-text';
import { quickDays, type WhenValue, whenEdit, whenOf } from '@/lib/date-picker';
import { duplicateRows } from '@/lib/duplicate';
import { displayName, iconFor } from '@/lib/list-icons';
import { listTree } from '@/lib/lists';
import { liveTags } from '@/lib/tags';
import { localDay, type PendingTask, type TaskFields } from '@/lib/tasks';
import { randomUuid } from '@/lib/uuid';
import { webOnly } from '@/lib/web-style';

// The task whose menu is open, shared by every row (long-press, or right-click on the web).
let openId: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Opens TickTick's row menu for a task: date, priority, move, tags, duplicate, delete. */
export function openTaskMenu(taskId: string) {
  openId = taskId;
  emit();
}

function closeTaskMenu() {
  openId = null;
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** TickTick's four flags, on Kairos's Eisenhower marks (FR-011). */
const FLAGS: { key: string; label: string; important: boolean | null; urgent: boolean | null; quadrant: 1 | 2 | 4 | null }[] = [
  { key: 'high', label: 'High', important: true, urgent: true, quadrant: 1 },
  { key: 'medium', label: 'Medium', important: true, urgent: null, quadrant: 2 },
  { key: 'low', label: 'Low', important: false, urgent: null, quadrant: 4 },
  { key: 'none', label: 'None', important: null, urgent: null, quadrant: null },
];

/** Rendered once, in the signed-in root: the menu of the task a row opened it for. */
export function TaskMenuHost() {
  const id = useSyncExternalStore(subscribe, () => openId, () => null);
  const { taskById } = useTasks();
  const task = id ? taskById.get(id) : undefined;
  if (!task || task.deletedAt) return null;
  return <TaskMenu key={task.id} task={task} onClose={closeTaskMenu} />;
}

type Page = 'main' | 'move' | 'tags' | 'date';

function TaskMenu({ task, onClose }: { task: PendingTask; onClose: () => void }) {
  const theme = useTheme();
  const { update, remove, restore, importRows, tasks, tags, folders, lists } = useTasks();
  const openTask = useOpenTask();
  const [page, setPage] = useState<Page>('main');
  const now = new Date();
  const today = localDay(now);
  const days = quickDays(today);

  const save = async (fields: TaskFields, message?: string) => {
    try {
      await update(task.id, fields);
      if (message) showActions(message, []);
    } catch {
      showActions("Couldn't save on this device. Try again.", []);
    }
  };

  /** A new due day: the time, reminders and repeat stay (the repeat moves its anchor); a start after it is cleared. */
  const moveTo = (day: string) => {
    const was = whenOf(task);
    const later = was.startDate !== null && was.startDate > day;
    applyWhen({ ...was, dueDate: day, startDate: later ? null : was.startDate, startTime: later ? null : was.startTime });
  };

  const applyWhen = (next: WhenValue) => {
    const fields = whenEdit(task, next) as TaskFields;
    if (Object.keys(fields).length > 0) void save(fields);
    onClose();
  };

  const duplicate = async () => {
    const rows = duplicateRows(task, tasks, randomUuid);
    try {
      await importRows(rows);
      showUndo(`Duplicated "${task.title}"`, () => void remove(rows[0].id));
    } catch {
      showActions("Couldn't duplicate on this device. Try again.", []);
    }
  };

  const del = async () => {
    try {
      const subtaskIds = await remove(task.id);
      showUndo(`Deleted "${task.title}"`, () => void restore(task.id, subtaskIds));
    } catch {
      showActions("Couldn't delete on this device. Try again.", []);
    }
  };

  if (page === 'date') {
    return (
      <DatePicker
        visible
        onClose={onClose}
        now={now}
        onDone={applyWhen}
        value={whenOf(task)}
      />
    );
  }

  const tree = listTree(folders, lists, tasks);
  const picked = FLAGS.find((f) => f.important === (task.important ?? null) && f.urgent === (task.urgent ?? null))?.key;

  return (
    <Sheet visible onClose={onClose} title={page === 'move' ? 'Move to' : page === 'tags' ? 'Tags' : task.title} anchored width={320}>
      {page === 'main' ? (
        <>
          <ThemedText type="smallBold" themeColor="textSecondary">
            Date
          </ThemedText>
          <View style={styles.iconRow}>
            <IconChoice icon="sun" label="Today" on={task.dueDate === days.today} onPress={() => moveTo(days.today)} />
            <IconChoice icon="sunrise" label="Tomorrow" on={task.dueDate === days.tomorrow} onPress={() => moveTo(days.tomorrow)} />
            <IconChoice icon="calendar" label="Next week" on={task.dueDate === days.nextWeek} onPress={() => moveTo(days.nextWeek)} />
            <IconChoice icon="more" label="Pick…" on={false} onPress={() => setPage('date')} />
          </View>
          <ThemedText type="smallBold" themeColor="textSecondary">
            Priority
          </ThemedText>
          <View style={styles.iconRow}>
            {FLAGS.map((f) => (
              <IconChoice
                key={f.key}
                icon="flag"
                filled={f.quadrant !== null}
                colour={f.quadrant === 1 ? theme.q1 : f.quadrant === 2 ? theme.q2 : f.quadrant === 4 ? theme.q4 : undefined}
                label={f.label}
                on={picked === f.key}
                onPress={() => {
                  void save({ important: f.important, urgent: f.urgent });
                  onClose();
                }}
              />
            ))}
          </View>
          <View style={[styles.rule, { backgroundColor: theme.border }]} />
          <MenuRows
            onDone={() => {}}
            items={[
              { key: 'open', label: 'Open', icon: 'chevronRight', onPress: () => (onClose(), openTask(task.id)) },
              { key: 'move', label: 'Move to', icon: 'list', stay: true, onPress: () => setPage('move') },
              { key: 'tags', label: 'Tags', icon: 'hash', stay: true, onPress: () => setPage('tags') },
              { key: 'duplicate', label: 'Duplicate', icon: 'copy', onPress: () => (onClose(), void duplicate()) },
              ...(Platform.OS === 'web'
                ? [
                    {
                      key: 'link',
                      label: 'Copy link',
                      icon: 'link' as const,
                      onPress: () => {
                        onClose();
                        const origin = (globalThis as { location?: { origin?: string } }).location?.origin ?? '';
                        void copyText(`${origin}/task/${task.id}`).then((ok) => showActions(ok ? 'Link copied' : "Couldn't copy the link", []));
                      },
                    },
                  ]
                : []),
              { key: 'delete', label: 'Delete', icon: 'trash', tone: 'danger', onPress: () => (onClose(), void del()) },
            ]}
          />
        </>
      ) : page === 'move' ? (
        <MenuRows
          onDone={onClose}
          items={[
            { key: 'inbox', label: 'Inbox', icon: 'inbox', selected: task.listId === null, onPress: () => void save({ list_id: null }, 'Moved to Inbox') },
            ...tree.loose.map(({ list }) => ({
              key: list.id,
              label: displayName(list.name),
              icon: iconFor(list, 'list'),
              selected: task.listId === list.id,
              onPress: () => void save({ list_id: list.id }, `Moved to ${displayName(list.name)}`),
            })),
            ...tree.folders
              .filter(({ lists: inFolder }) => inFolder.length > 0)
              .flatMap(({ folder, lists: inFolder }) => [
                { key: `f-${folder.id}`, heading: folder.name },
                ...inFolder.map(({ list }) => ({
                  key: list.id,
                  label: displayName(list.name),
                  icon: iconFor(list, 'list'),
                  selected: task.listId === list.id,
                  onPress: () => void save({ list_id: list.id }, `Moved to ${displayName(list.name)}`),
                })),
              ]),
          ]}
        />
      ) : (
        <View style={styles.tags}>
          {liveTags(tags).map((t) => {
            const on = task.tagIds.includes(t.id);
            return (
              <TagChip
                key={t.id}
                name={t.name}
                colour={t.colour}
                icon={t.icon}
                selected={on}
                onPress={() => void save({ tag_ids: on ? task.tagIds.filter((x) => x !== t.id) : [...task.tagIds, t.id] })}
              />
            );
          })}
          {liveTags(tags).length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              No tags yet. Type #name in a task to make one.
            </ThemedText>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}

function IconChoice({
  icon,
  label,
  on,
  onPress,
  colour,
  filled = false,
}: {
  icon: IconName;
  label: string;
  on: boolean;
  onPress: () => void;
  colour?: string;
  filled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-pressed={on}
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => [
        styles.iconChoice,
        { backgroundColor: on ? theme.accentSoft : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent' },
        webOnly<ViewStyle>({ cursor: 'pointer' }),
      ]}>
      <Icon name={icon} size={20} color={colour ?? (on ? theme.accent : theme.textSecondary)} filled={filled} />
      <ThemedText type="caption" style={{ color: on ? theme.accent : theme.textSecondary }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  iconRow: {
    flexDirection: 'row',
    gap: Spacing.one,
  },
  iconChoice: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
  rule: {
    height: StyleSheet.hairlineWidth,
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
