import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { Card } from '@/components/card';
import { Choice, choiceStyles } from '@/components/choice';
import { Icon, type IconName } from '@/components/icon';
import { ScreenHeader } from '@/components/screen-header';
import { SearchResults } from '@/components/search-results';
import { SectionHeader } from '@/components/section-header';
import { TAG_SWATCH } from '@/components/tag-chip';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { useTasks } from '@/hooks/use-tasks';
import { listTree } from '@/lib/lists';
import { isActive } from '@/lib/projects';
import { queryWords } from '@/lib/search';
import { tagCounts } from '@/lib/tags';
import { isWaiting } from '@/lib/waiting';
import { webOnly } from '@/lib/web-style';

type Tone = 'accent' | 'q1' | 'q2' | 'q3' | 'q4' | 'success';

const TONE: Record<Tone, { fg: ThemeColor; bg: ThemeColor }> = {
  accent: { fg: 'accent', bg: 'accentSoft' },
  q1: { fg: 'q1', bg: 'q1Soft' },
  q2: { fg: 'q2', bg: 'q2Soft' },
  q3: { fg: 'q3', bg: 'q3Soft' },
  q4: { fg: 'q4', bg: 'q4Soft' },
  success: { fg: 'success', bg: 'successSoft' },
};

/** A smart-list tile: an icon on a pastel disc, the open count, and its name. */
function Tile({ label, count, icon, tone, href, hint }: { label: string; count?: number; icon: IconName; tone: Tone; href: string; hint?: string }) {
  const theme = useTheme();
  const colours = TONE[tone];
  return (
    <Card
      onPress={() => router.push(href as never)}
      role="link"
      accessibilityLabel={count === undefined ? label : `${label}, ${count} open`}
      accessibilityHint={hint}
      style={styles.tile}>
      <View style={styles.tileTop}>
        <View style={[styles.disc, { backgroundColor: theme[colours.bg] }]}>
          <Icon name={icon} size={18} color={theme[colours.fg]} />
        </View>
        {count === undefined ? (
          <Icon name="chevronRight" size={16} color={theme.textTertiary} />
        ) : (
          <ThemedText type="headline" style={styles.tileCount}>
            {count}
          </ThemedText>
        )}
      </View>
      <ThemedText type="smallBold" numberOfLines={1}>
        {label}
      </ThemedText>
    </Card>
  );
}

/** A row in a list group: colour dot, name, open count, chevron. */
function NavRow({ label, count, href, dot, icon, indent = false, last = false }: { label: string; count?: number; href: string; dot?: string; icon?: IconName; indent?: boolean; last?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      accessibilityLabel={count === undefined ? label : `${label}, ${count} open`}
      onPress={() => router.push(href as never)}
      style={(state) => [
        styles.row,
        indent && styles.indent,
        { borderBottomColor: last ? 'transparent' : theme.border },
        (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
        webOnly<ViewStyle>({ transition: 'background-color 120ms ease', cursor: 'pointer' }),
      ]}>
      {icon ? (
        <Icon name={icon} size={16} color={theme.textSecondary} />
      ) : (
        <View style={[styles.dot, { backgroundColor: dot ?? theme.textTertiary }]} />
      )}
      <ThemedText numberOfLines={1} style={styles.rowLabel}>
        {label}
      </ThemedText>
      {count === undefined || count === 0 ? null : (
        <ThemedText type="mono" themeColor="textSecondary">
          {count}
        </ThemedText>
      )}
      <Icon name="chevronRight" size={16} color={theme.textTertiary} />
    </Pressable>
  );
}

/** New list (optionally in a folder), folder or tag, typed inline. */
function NewItem() {
  const theme = useTheme();
  const { createList, createFolder, createTag, folders } = useTasks();
  const [kind, setKind] = useState<'list' | 'folder' | 'tag' | null>(null);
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
      setKind(null);
      setName('');
      setFolderId(null);
      setError(null);
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  if (!kind) {
    return (
      <View style={styles.newButtons}>
        <Button label="List" icon="plus" size="sm" variant="secondary" accessibilityLabel="New list" onPress={() => setKind('list')} />
        <Button label="Folder" icon="folder" size="sm" variant="secondary" accessibilityLabel="New folder" onPress={() => setKind('folder')} />
        <Button label="Tag" icon="hash" size="sm" variant="secondary" accessibilityLabel="New tag" onPress={() => setKind('tag')} />
      </View>
    );
  }

  return (
    <Card selected style={styles.form}>
      <View style={styles.formHead}>
        <Icon name={kind === 'folder' ? 'folder' : kind === 'tag' ? 'hash' : 'list'} size={18} color="accent" />
        <ThemedText type="headline">{kind === 'folder' ? 'New folder' : kind === 'tag' ? 'New tag' : 'New list'}</ThemedText>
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
        <View style={styles.folderPick}>
          <ThemedText type="kicker" themeColor="textSecondary">
            In folder
          </ThemedText>
          <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Folder">
            <Choice label="No folder" selected={folderId === null} onPress={() => setFolderId(null)} />
            {liveFolders.map((f) => (
              <Choice key={f.id} label={f.name} selected={folderId === f.id} onPress={() => setFolderId(f.id)} />
            ))}
          </View>
        </View>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={styles.formActions}>
        <Button label="Create" icon="check" variant="primary" onPress={() => void create()} />
        <Button
          label="Cancel"
          variant="ghost"
          onPress={() => {
            setKind(null);
            setName('');
            setError(null);
          }}
        />
      </View>
    </Card>
  );
}

/** Search field (S-23): while it holds a word, the results replace the list navigation. */
function SearchField({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const theme = useTheme();
  const shadows = useShadows();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        styles.search,
        { backgroundColor: theme.backgroundElement, borderColor: focused ? theme.accent : theme.border },
        webOnly<ViewStyle>({ boxShadow: focused ? shadows.focus : shadows.card, transition: 'border-color 140ms ease, box-shadow 140ms ease' }),
      ]}>
      <Icon name="search" size={18} color={focused ? theme.accent : theme.textTertiary} />
      <ThemedTextInput
        bare
        value={query}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="Search tasks, notes, people…"
        accessibilityLabel="Search tasks"
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        style={styles.searchInput}
      />
      {query.length > 0 ? <IconButton icon="x" size="sm" accessibilityLabel="Clear search" onPress={() => onChange('')} /> : null}
    </View>
  );
}

/** Search, smart lists, folders with their lists, lists outside folders, and tags. */
export default function ListsScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const { tasks, folders, lists, tags, meetingNotes, projects, habits } = useTasks();
  const tree = listTree(folders, lists, tasks);
  const tagEntries = tagCounts(tags, tasks);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const searching = queryWords(query).length > 0;
  const columns = width >= 640 ? 3 : 2;

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const tiles: { label: string; count?: number; icon: IconName; tone: Tone; href: string; hint?: string }[] = [
    { label: 'All tasks', count: tree.all, icon: 'layers', tone: 'accent', href: '/lists/all' },
    { label: 'Inbox', count: tree.inbox, icon: 'inbox', tone: 'q4', href: '/lists/inbox', hint: 'Tasks in no list' },
    { label: 'Waiting', count: tasks.filter(isWaiting).length, icon: 'hourglass', tone: 'q3', href: '/waiting', hint: 'Tasks others owe you' },
    { label: 'Meetings', count: meetingNotes.length, icon: 'users', tone: 'q2', href: '/meeting-notes' },
    { label: 'Projects', count: projects.filter(isActive).length, icon: 'briefcase', tone: 'q1', href: '/projects' },
    { label: 'Habits', count: habits.filter((h) => !h.deletedAt).length, icon: 'sprout', tone: 'success', href: '/habits' },
  ];

  return (
    <TaskScreen
      header={
        <ScreenHeader title="Every task, in its place." marked="in its place." kicker="Lists">
          <SearchField query={query} onChange={setQuery} />
        </ScreenHeader>
      }>
      {searching ? (
        <SearchResults query={query} />
      ) : (
        <>
          <View style={styles.tiles}>
            {tiles.map((tile) => (
              <View key={tile.href} style={{ width: `${100 / columns}%`, padding: Spacing.one + 1 }}>
                <Tile {...tile} />
              </View>
            ))}
          </View>

          <View style={styles.section}>
            <SectionHeader title="Review" icon="activity" />
            <Card padded={false} style={styles.group}>
              <NavRow label="Weekly review" icon="undo" href="/weekly-review" />
              <NavRow label="Reports" icon="chart" href="/reports" />
              <NavRow label="AI activity" icon="sparkles" href="/ai-activity" last />
            </Card>
          </View>

          <View style={styles.section}>
            <SectionHeader title="Lists" icon="list" count={tree.folders.reduce((n, f) => n + f.lists.length, 0) + tree.loose.length} />
            {tree.folders.map(({ folder, lists: inFolder }) => {
              const open = !collapsed.has(folder.id);
              const openTasks = inFolder.reduce((n, l) => n + l.open, 0);
              return (
                <Card key={folder.id} padded={false} style={styles.group}>
                  <View style={[styles.folderRow, { borderBottomColor: open && inFolder.length > 0 ? theme.border : 'transparent' }]}>
                    <Pressable
                      role="button"
                      aria-expanded={open}
                      accessibilityLabel={`${folder.name} folder, ${inFolder.length} lists`}
                      onPress={() => toggle(folder.id)}
                      style={[styles.folderName, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
                      <View style={[styles.folderIcon, { backgroundColor: theme.backgroundSelected }]}>
                        <Icon name="folder" size={16} color={theme.textSecondary} />
                      </View>
                      <View style={styles.flex}>
                        <ThemedText type="smallBold" numberOfLines={1}>
                          {folder.name}
                        </ThemedText>
                        <ThemedText type="caption" themeColor="textSecondary">
                          {inFolder.length} {inFolder.length === 1 ? 'list' : 'lists'} · {openTasks} open
                        </ThemedText>
                      </View>
                      <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} color={theme.textTertiary} />
                    </Pressable>
                    <IconButton icon="pencil" size="sm" accessibilityLabel={`Edit folder ${folder.name}`} role="link" onPress={() => router.push(`/folders/${folder.id}` as never)} />
                  </View>
                  {open
                    ? inFolder.map(({ list, open: count }, i) => (
                        <NavRow
                          key={list.id}
                          label={list.name}
                          count={count}
                          dot={(list.colour && TAG_SWATCH[list.colour]) || undefined}
                          href={`/lists/${list.id}`}
                          indent
                          last={i === inFolder.length - 1}
                        />
                      ))
                    : null}
                  {open && inFolder.length === 0 ? (
                    <ThemedText type="small" themeColor="textSecondary" style={styles.emptyFolder}>
                      No lists yet
                    </ThemedText>
                  ) : null}
                </Card>
              );
            })}
            {tree.loose.length > 0 ? (
              <Card padded={false} style={styles.group}>
                {tree.loose.map(({ list, open: count }, i) => (
                  <NavRow
                    key={list.id}
                    label={list.name}
                    count={count}
                    dot={(list.colour && TAG_SWATCH[list.colour]) || undefined}
                    href={`/lists/${list.id}`}
                    last={i === tree.loose.length - 1}
                  />
                ))}
              </Card>
            ) : null}
          </View>

          {tagEntries.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader title="Tags" icon="hash" count={tagEntries.length} />
              <View style={styles.tags}>
                {tagEntries.map(({ tag, open: count }) => (
                  <Pressable
                    key={tag.id}
                    role="link"
                    accessibilityLabel={`#${tag.name}, ${count} open`}
                    onPress={() => router.push(`/tags/${tag.id}` as never)}
                    style={(state) => [
                      styles.tag,
                      {
                        backgroundColor: (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : theme.backgroundElement,
                        borderColor: theme.border,
                        transform: [{ scale: state.pressed ? 0.97 : 1 }],
                      },
                      webOnly<ViewStyle>({ transition: 'background-color 120ms ease, transform 120ms ease', cursor: 'pointer' }),
                    ]}>
                    <View style={[styles.dot, { backgroundColor: (tag.colour && TAG_SWATCH[tag.colour]) || theme.textTertiary }]} />
                    <ThemedText type="smallBold">#{tag.name}</ThemedText>
                    {count > 0 ? (
                      <ThemedText type="mono" themeColor="textSecondary">
                        {count}
                      </ThemedText>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.section}>
            <NewItem />
          </View>
        </>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 48,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.pill,
    borderWidth: 1,
    marginTop: Spacing.two,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
  },
  tiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    margin: -(Spacing.one + 1),
  },
  tile: {
    gap: Spacing.three - 4,
    padding: Spacing.three,
  },
  tileTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  disc: {
    width: 36,
    height: 36,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileCount: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: 700,
    fontVariant: ['tabular-nums'],
  },
  section: {
    gap: Spacing.two + 2,
    paddingTop: Spacing.four,
  },
  group: {
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 50,
    paddingHorizontal: Spacing.three,
    borderBottomWidth: 1,
  },
  rowLabel: {
    flex: 1,
  },
  indent: {
    paddingLeft: Spacing.three + 30,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingRight: Spacing.two,
    borderBottomWidth: 1,
  },
  folderName: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    paddingVertical: Spacing.two + 2,
    paddingLeft: Spacing.three - 4,
  },
  folderIcon: {
    width: 30,
    height: 30,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyFolder: {
    paddingVertical: Spacing.three - 4,
    paddingHorizontal: Spacing.three + 30,
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 36,
    paddingHorizontal: Spacing.three - 2,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  newButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  form: {
    gap: Spacing.three - 4,
  },
  formHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  folderPick: {
    gap: Spacing.two,
  },
  formActions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
});
