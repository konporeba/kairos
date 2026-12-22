import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { SearchResults } from '@/components/search-results';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { listTree } from '@/lib/lists';
import { isActive } from '@/lib/projects';
import { queryWords } from '@/lib/search';
import { tagCounts } from '@/lib/tags';
import { isWaiting } from '@/lib/waiting';

function NavRow({ label, count, href, indent = false }: { label: string; count?: number; href: string; indent?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      accessibilityLabel={count === undefined ? label : `${label}, ${count} open`}
      onPress={() => router.push(href as never)}
      style={[styles.row, { borderBottomColor: theme.backgroundSelected }, indent && styles.indent]}>
      <ThemedText>{label}</ThemedText>
      {count === undefined ? null : (
        <ThemedText type="small" themeColor="textSecondary">
          {count}
        </ThemedText>
      )}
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
      <View style={[choiceStyles.choices, styles.newButtons]}>
        <Pressable role="button" onPress={() => setKind('list')}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            + New list
          </ThemedText>
        </Pressable>
        <Pressable role="button" onPress={() => setKind('folder')}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            + New folder
          </ThemedText>
        </Pressable>
        <Pressable role="button" onPress={() => setKind('tag')}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            + New tag
          </ThemedText>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.form}>
      <ThemedText type="smallBold">{kind === 'folder' ? 'New folder' : kind === 'tag' ? 'New tag' : 'New list'}</ThemedText>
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
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        <Choice label="Create" selected onPress={() => void create()} />
        <Choice
          label="Cancel"
          selected={false}
          onPress={() => {
            setKind(null);
            setName('');
            setError(null);
          }}
        />
      </View>
    </View>
  );
}

/** Search field (S-23): while it holds a word, the results replace the list navigation. */
function SearchField({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const theme = useTheme();
  return (
    <View style={styles.search}>
      <ThemedTextInput
        value={query}
        onChangeText={onChange}
        placeholder="Search tasks"
        accessibilityLabel="Search tasks"
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        style={styles.searchInput}
      />
      {query.length > 0 ? (
        <Pressable role="button" accessibilityLabel="Clear search" hitSlop={10} onPress={() => onChange('')} style={styles.clear}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ✕
          </ThemedText>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Search, then all tasks, the Inbox, folders with their lists, lists outside folders, and tags. */
export default function ListsScreen() {
  const theme = useTheme();
  const { tasks, folders, lists, tags, meetingNotes, projects } = useTasks();
  const tree = listTree(folders, lists, tasks);
  const tagEntries = tagCounts(tags, tasks);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const searching = queryWords(query).length > 0;

  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <ThemedText type="subtitle">Lists</ThemedText>
          <SearchField query={query} onChange={setQuery} />
        </View>
      }>
      {searching ? (
        <SearchResults query={query} />
      ) : (
        <>
          <NavRow label="All tasks" count={tree.all} href="/lists/all" />
          <NavRow label="Inbox" count={tree.inbox} href="/lists/inbox" />
          <NavRow label="Waiting" count={tasks.filter(isWaiting).length} href="/waiting" />
          <NavRow label="Meetings" count={meetingNotes.length} href="/meeting-notes" />
          <NavRow label="Projects" count={projects.filter(isActive).length} href="/projects" />
          <NavRow label="Reports" href="/reports" />
          <NavRow label="Weekly review" href="/weekly-review" />

          {tree.folders.map(({ folder, lists: inFolder }) => {
            const open = !collapsed.has(folder.id);
            return (
              <View key={folder.id}>
                <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
                  <Pressable
                    role="button"
                    aria-expanded={open}
                    accessibilityLabel={`${folder.name} folder, ${inFolder.length} lists`}
                    onPress={() => toggle(folder.id)}
                    style={styles.folderName}>
                    <ThemedText type="smallBold">
                      {open ? '▾' : '▸'} {folder.name}
                    </ThemedText>
                  </Pressable>
                  <Pressable
                    role="link"
                    accessibilityLabel={`Edit folder ${folder.name}`}
                    onPress={() => router.push(`/folders/${folder.id}` as never)}>
                    <ThemedText type="small" style={{ color: theme.accent }}>
                      Edit
                    </ThemedText>
                  </Pressable>
                </View>
                {open
                  ? inFolder.map(({ list, open: count }) => (
                      <NavRow key={list.id} label={list.name} count={count} href={`/lists/${list.id}`} indent />
                    ))
                  : null}
                {open && inFolder.length === 0 ? (
                  <ThemedText type="small" themeColor="textSecondary" style={[styles.indent, styles.emptyFolder]}>
                    No lists yet
                  </ThemedText>
                ) : null}
              </View>
            );
          })}

          {tree.loose.map(({ list, open: count }) => (
            <NavRow key={list.id} label={list.name} count={count} href={`/lists/${list.id}`} />
          ))}

          {tagEntries.length > 0 ? (
            <ThemedText type="smallBold" themeColor="textSecondary" style={styles.heading}>
              Tags
            </ThemedText>
          ) : null}
          {tagEntries.map(({ tag, open: count }) => (
            <NavRow key={tag.id} label={`#${tag.name}`} count={count} href={`/tags/${tag.id}`} />
          ))}

          <NewItem />
        </>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  search: {
    justifyContent: 'center',
  },
  searchInput: {
    paddingRight: Spacing.five,
  },
  clear: {
    position: 'absolute',
    right: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  indent: {
    paddingLeft: Spacing.four,
  },
  folderName: {
    flex: 1,
  },
  emptyFolder: {
    paddingVertical: Spacing.two,
  },
  heading: {
    paddingTop: Spacing.four,
  },
  newButtons: {
    paddingTop: Spacing.four,
    gap: Spacing.four,
  },
  form: {
    gap: Spacing.two,
    paddingTop: Spacing.four,
  },
});
