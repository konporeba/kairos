import { router } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { Choice, choiceStyles } from '@/components/choice';
import { Icon, type IconName } from '@/components/icon';
import { ItemEditor } from '@/components/item-editor';
import { ItemIcon } from '@/components/item-icon';
import { KairosMark } from '@/components/kairos-mark';
import { MenuSheet, Sheet } from '@/components/sheet';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showUndo } from '@/components/undo-toast';
import { Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useContextMenu } from '@/hooks/use-context-menu';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { displayName } from '@/lib/list-icons';
import { type Folder, type List, listTree } from '@/lib/lists';
import type { Tag } from '@/lib/tags';
import { type ListRef, refParam, SMART_LABEL, type SmartList, smartCounts } from '@/lib/smart-lists';
import { tagCounts } from '@/lib/tags';
import { webOnly } from '@/lib/web-style';

const SMART_ICON: Record<SmartList, IconName> = {
  today: 'sun',
  tomorrow: 'sunrise',
  week: 'calendar',
  inbox: 'inbox',
  all: 'layers',
  waiting: 'hourglass',
  completed: 'checkCircle',
  trash: 'trash',
};

// On a phone the drawer also holds the places the wide rail shows.
const PLACES: { label: string; icon: IconName; href: string }[] = [
  { label: 'Day plan', icon: 'sunrise', href: '/plan' },
  { label: 'Projects', icon: 'rocket', href: '/projects' },
  { label: 'Meeting notes', icon: 'users', href: '/meeting-notes' },
  { label: 'Weekly review', icon: 'clipboardList', href: '/weekly-review' },
  { label: 'Reports', icon: 'chart', href: '/reports' },
  { label: 'AI activity', icon: 'activity', href: '/ai-activity' },
];

type Target = { kind: 'list'; item: List } | { kind: 'tag'; item: Tag } | { kind: 'folder'; item: Folder };

/**
 * The Tasks tab's list navigation, like TickTick's sidebar: smart lists with their open counts,
 * folders with their lists, tags, then Completed and Trash. Lists and tags show their
 * interface icon and their name without its emoji; right-click (web) or long-press one for
 * Edit (name, icon, colour, folder) and Delete. The phone shows it as a drawer, with the other
 * places and Settings at the end; a wide window shows it as a column (those are in the rail).
 */
export function ListNav({ current, onPick, onLeave }: { current: ListRef; onPick: (ref: ListRef) => void; onLeave?: () => void }) {
  const theme = useTheme();
  const now = useNow();
  const wide = useWindowDimensions().width >= WideBreakpoint;
  const { tasks, folders, lists, tags, removeFolder, restoreFolder } = useTasks();
  const [menuFor, setMenuFor] = useState<Target | null>(null);
  const [editing, setEditing] = useState<Target | null>(null);
  const counts = useMemo(() => smartCounts(tasks, lists, now), [tasks, lists, now]);
  const tree = useMemo(() => listTree(folders, lists, tasks), [folders, lists, tasks]);
  const tagEntries = useMemo(() => tagCounts(tags, tasks), [tags, tasks]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const active = refParam(current);

  const go = (href: string) => {
    onLeave?.();
    router.push(href as never);
  };
  const toggle = (id: string) =>
    setCollapsed((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.brand}>
        <KairosMark size={26} />
        <ThemedText type="headline" style={styles.wordmark}>
          Kairos
        </ThemedText>
      </View>

      <View role="list" style={styles.group}>
        {(['today', 'tomorrow', 'week', 'inbox', 'all', 'waiting'] as const).map((key) => (
          <NavItem key={key} label={SMART_LABEL[key]} icon={SMART_ICON[key]} count={counts[key]} active={active === key} onPress={() => onPick({ kind: 'smart', key })} />
        ))}
      </View>

      <GroupHead title="Lists" action={<IconButton icon="plus" size="sm" accessibilityLabel="New list, folder or tag" onPress={() => setAdding((v) => !v)} />} />
      {adding ? <NewItem onDone={() => setAdding(false)} /> : null}
      <View style={styles.group}>
        {tree.folders.map(({ folder, lists: inFolder }) => {
          const open = !collapsed.has(folder.id);
          return (
            <View key={folder.id}>
              <View style={styles.folderRow}>
                <FolderToggle open={open} label={`${folder.name} folder, ${inFolder.length} lists`} onMenu={() => setMenuFor({ kind: 'folder', item: folder })} onPress={() => toggle(folder.id)}>
                  <Icon name="folder" size={18} color={theme.textSecondary} />
                  <ThemedText numberOfLines={1} style={styles.flex}>
                    {folder.name}
                  </ThemedText>
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={15} color={theme.textTertiary} />
                </FolderToggle>
                <IconButton icon="pencil" size="sm" accessibilityLabel={`Edit folder ${folder.name}`} role="link" onPress={() => go(`/folders/${folder.id}`)} />
              </View>
              {open
                ? inFolder.map(({ list, open: count }) => (
                    <NavItem
                      key={list.id}
                      label={displayName(list.name)}
                      leading={<ItemIcon item={list} kind="list" size={18} colour={active === `list:${list.id}` ? theme.accent : undefined} />}
                      count={count}
                      indent
                      active={active === `list:${list.id}`}
                      onPress={() => onPick({ kind: 'list', id: list.id })}
                      onMenu={() => setMenuFor({ kind: 'list', item: list })}
                    />
                  ))
                : null}
            </View>
          );
        })}
        {tree.loose.map(({ list, open: count }) => (
          <NavItem
            key={list.id}
            label={displayName(list.name)}
            leading={<ItemIcon item={list} kind="list" size={18} colour={active === `list:${list.id}` ? theme.accent : undefined} />}
            count={count}
            active={active === `list:${list.id}`}
            onPress={() => onPick({ kind: 'list', id: list.id })}
            onMenu={() => setMenuFor({ kind: 'list', item: list })}
          />
        ))}
        {tree.folders.length === 0 && tree.loose.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
            No lists yet. Tap + to add one, or import your TickTick lists in Settings.
          </ThemedText>
        ) : null}
      </View>

      {tagEntries.length > 0 ? (
        <>
          <GroupHead title="Tags" />
          <View style={styles.group}>
            {tagEntries.map(({ tag, open: count }) => (
              <NavItem
                key={tag.id}
                label={displayName(tag.name)}
                leading={<ItemIcon item={tag} kind="tag" size={18} colour={active === `tag:${tag.id}` ? theme.accent : undefined} />}
                count={count}
                active={active === `tag:${tag.id}`}
                onPress={() => onPick({ kind: 'tag', id: tag.id })}
                onMenu={() => setMenuFor({ kind: 'tag', item: tag })}
              />
            ))}
          </View>
        </>
      ) : null}

      {/* Like TickTick: Completed and Trash under the lists and tags. */}
      <View style={[styles.group, styles.closed, { borderTopColor: theme.border }]}>
        {(['completed', 'trash'] as SmartList[]).map((key) => (
          <NavItem key={key} label={SMART_LABEL[key]} icon={SMART_ICON[key]} active={active === key} onPress={() => onPick({ kind: 'smart', key })} />
        ))}
      </View>

      {wide ? null : (
        <>
          <GroupHead title="More" />
          <View style={styles.group}>
            {PLACES.map((p) => (
              <NavItem key={p.href} label={p.label} icon={p.icon} onPress={() => go(p.href)} role="link" />
            ))}
          </View>
          <View style={[styles.group, styles.footer, { borderTopColor: theme.border }]}>
            <NavItem label="Settings" icon="settings" onPress={() => go('/account')} role="link" />
          </View>
        </>
      )}

      <MenuSheet
        visible={menuFor !== null}
        onClose={() => setMenuFor(null)}
        title={menuFor ? (menuFor.kind === 'folder' ? menuFor.item.name : displayName(menuFor.item.name)) : undefined}
        items={
          menuFor === null
            ? []
            : menuFor.kind === 'folder'
              ? [
                  { key: 'edit', label: 'Edit folder', icon: 'pencil', onPress: () => go(`/folders/${menuFor.item.id}`) },
                  {
                    key: 'delete',
                    label: 'Delete folder',
                    hint: 'Its lists stay, outside any folder',
                    icon: 'trash',
                    tone: 'danger',
                    onPress: () => {
                      const folder = menuFor.item;
                      void removeFolder(folder.id).then((listIds) => showUndo(`Deleted folder "${folder.name}"`, () => void restoreFolder(folder.id, listIds)));
                    },
                  },
                ]
              : [
                  { key: 'open', label: 'Open', icon: 'chevronRight', onPress: () => onPick(menuFor.kind === 'list' ? { kind: 'list', id: menuFor.item.id } : { kind: 'tag', id: menuFor.item.id }) },
                  { key: 'edit', label: 'Edit', hint: 'Name, icon, colour' + (menuFor.kind === 'list' ? ', folder' : ''), icon: 'pencil', onPress: () => setEditing(menuFor) },
                ]
        }
      />
      <Sheet visible={editing !== null && editing.kind !== 'folder'} onClose={() => setEditing(null)} title={editing?.kind === 'tag' ? 'Edit tag' : 'Edit list'} anchored width={380}>
        {editing && editing.kind !== 'folder' ? <ItemEditor key={editing.item.id} kind={editing.kind} item={editing.item} onDone={() => setEditing(null)} /> : null}
      </Sheet>
    </ScrollView>
  );
}

/** A folder's row: tap folds it; right-click (web) or long-press opens its menu. */
function FolderToggle({ open, label, onPress, onMenu, children }: { open: boolean; label: string; onPress: () => void; onMenu: () => void; children: ReactNode }) {
  const ref = useContextMenu(onMenu);
  return (
    <Pressable
      ref={ref}
      role="button"
      aria-expanded={open}
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onMenu}
      style={[styles.item, styles.flex, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
      {children}
    </Pressable>
  );
}

function GroupHead({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <View style={styles.groupHead}>
      <ThemedText type="kicker" themeColor="textTertiary" style={styles.flex}>
        {title}
      </ThemedText>
      {action}
    </View>
  );
}

function NavItem({
  label,
  icon,
  leading,
  count,
  active = false,
  indent = false,
  role = 'button',
  onPress,
  onMenu,
}: {
  label: string;
  icon?: IconName;
  /** In place of `icon`: a list's or tag's own icon. */
  leading?: ReactNode;
  count?: number;
  active?: boolean;
  indent?: boolean;
  role?: 'button' | 'link';
  onPress: () => void;
  /** Right-click (web) or long-press: the item's menu. */
  onMenu?: () => void;
}) {
  const theme = useTheme();
  const ref = useContextMenu(onMenu);
  return (
    <Pressable
      ref={ref}
      onLongPress={onMenu}
      role={role}
      aria-current={active ? 'page' : undefined}
      accessibilityLabel={count ? `${label}, ${count} open` : label}
      onPress={onPress}
      style={(state) => [
        styles.item,
        indent && styles.indent,
        active ? { backgroundColor: theme.accentSoft } : (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
        webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease' }),
      ]}>
      {leading ?? (icon ? <Icon name={icon} size={18} color={active ? theme.accent : theme.textSecondary} /> : null)}
      <ThemedText numberOfLines={1} style={[styles.flex, active ? { color: theme.accent, fontWeight: 600 } : null]}>
        {label}
      </ThemedText>
      {count ? (
        <ThemedText type="caption" themeColor="textTertiary" style={styles.count}>
          {count}
        </ThemedText>
      ) : null}
    </Pressable>
  );
}

/** New list (optionally in a folder), folder or tag, typed inline. */
function NewItem({ onDone }: { onDone: () => void }) {
  const theme = useTheme();
  const { createList, createFolder, createTag, folders } = useTasks();
  const [kind, setKind] = useState<'list' | 'folder' | 'tag'>('list');
  const [name, setName] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const liveFolders = folders.filter((f) => !f.deletedAt).sort((a, b) => a.name.localeCompare(b.name));

  async function create() {
    const trimmed = name.trim();
    if (!trimmed) return setError('Give it a name.');
    try {
      if (kind === 'folder') await createFolder(trimmed);
      else if (kind === 'tag') await createTag(trimmed.replace(/^#/, ''));
      else await createList(trimmed, folderId);
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  return (
    <View style={[styles.newItem, { backgroundColor: theme.background, borderColor: theme.border }]}>
      <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="What to add">
        <Choice label="List" selected={kind === 'list'} onPress={() => setKind('list')} />
        <Choice label="Folder" selected={kind === 'folder'} onPress={() => setKind('folder')} />
        <Choice label="Tag" selected={kind === 'tag'} onPress={() => setKind('tag')} />
      </View>
      <ThemedTextInput
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void create()}
        placeholder={kind === 'folder' ? 'Folder name — e.g. Work' : kind === 'tag' ? 'Tag name — e.g. client' : 'List name — e.g. Home'}
        accessibilityLabel={kind === 'folder' ? 'Folder name' : kind === 'tag' ? 'Tag name' : 'List name'}
        autoFocus
      />
      {kind === 'list' && liveFolders.length > 0 ? (
        <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Folder">
          <Choice label="No folder" selected={folderId === null} onPress={() => setFolderId(null)} />
          {liveFolders.map((f) => (
            <Choice key={f.id} label={f.name} selected={folderId === f.id} onPress={() => setFolderId(f.id)} />
          ))}
        </View>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        <Button label="Add" icon="check" size="sm" variant="primary" onPress={() => void create()} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={onDone} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    paddingHorizontal: Spacing.two,
    paddingBottom: Spacing.four,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.two + 2,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.three,
  },
  wordmark: {
    fontSize: 19,
    letterSpacing: -0.5,
  },
  group: {
    gap: 1,
  },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    paddingLeft: Spacing.two + 2,
    paddingTop: Spacing.three,
  },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 40,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.md,
  },
  indent: {
    paddingLeft: Spacing.two + 2 + 26,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    marginHorizontal: 4.5,
  },
  count: {
    fontVariant: ['tabular-nums'],
  },
  note: {
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.two,
  },
  newItem: {
    gap: Spacing.two,
    padding: Spacing.three - 4,
    marginBottom: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  closed: {
    marginTop: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footer: {
    marginTop: Spacing.three,
    paddingTop: Spacing.two,
    borderTopWidth: 1,
  },
});
