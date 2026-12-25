import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { TAG_SWATCH } from '@/components/tag-chip';
import { showUndo } from '@/components/undo-toast';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { EmptyState, SectionHeader } from '@/components/section-header';
import { Backdrop } from '@/components/backdrop';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { Folder } from '@/lib/lists';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

/** Rename a folder, add a list to it, or delete it (its lists stay, outside any folder). */
export default function FolderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { folders, loaded } = useTasks();
  const folder = folders.find((f) => f.id === id && !f.deletedAt);

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <BackButton label="Back to Lists" onPress={goBack} />
        {!loaded ? null : folder ? (
          <FolderEditor key={folder.id} folder={folder} />
        ) : (
          <EmptyState icon="search" title="Folder not found" hint="It may have been deleted on another device." />
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

function FolderEditor({ folder }: { folder: Folder }) {
  const theme = useTheme();
  const { lists, renameFolder, removeFolder, restoreFolder, createList } = useTasks();
  const [name, setName] = useState(folder.name);
  const [newList, setNewList] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inFolder = lists.filter((l) => l.folderId === folder.id && !l.deletedAt).sort((a, b) => a.name.localeCompare(b.name));

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return setError('A folder needs a name.');
    try {
      if (trimmed !== folder.name) await renameFolder(folder.id, trimmed);
      goBack();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function addList() {
    const trimmed = newList.trim();
    if (!trimmed) return;
    try {
      await createList(trimmed, folder.id);
      setNewList('');
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function remove() {
    try {
      const moved = await removeFolder(folder.id);
      showUndo(`Deleted folder "${folder.name}"`, () => void restoreFolder(folder.id, moved));
      goBack();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      <ScreenTitle kicker="Folder" title={folder.name} />

      <Card style={styles.section}>
        <ThemedText type="smallBold" nativeID="folder-name">
          Name
        </ThemedText>
        <ThemedTextInput value={name} onChangeText={setName} accessibilityLabel="Folder name" onSubmitEditing={() => void save()} />
      </Card>

      <View style={styles.section}>
        <SectionHeader title="Lists in this folder" icon="list" count={inFolder.length} />
        <Card padded={false} style={styles.group}>
          {inFolder.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.none}>
              None yet — add the first one below.
            </ThemedText>
          ) : (
            inFolder.map((l) => (
              <Pressable
                key={l.id}
                role="link"
                onPress={() => router.push(`/lists/${l.id}` as never)}
                style={(state) => [
                  styles.listRow,
                  { borderBottomColor: theme.border },
                  (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
                ]}>
                <View style={[styles.dot, { backgroundColor: (l.colour && TAG_SWATCH[l.colour]) || theme.textTertiary }]} />
                <ThemedText style={styles.grow} numberOfLines={1}>
                  {l.name}
                </ThemedText>
                <Icon name="chevronRight" size={16} color="textSecondary" />
              </Pressable>
            ))
          )}
          <View style={styles.addRow}>
            <Icon name="plus" size={16} color="accent" />
            <ThemedTextInput
              bare
              value={newList}
              onChangeText={setNewList}
              onSubmitEditing={() => void addList()}
              placeholder="Add a list — type a name, then Enter"
              accessibilityLabel="New list in this folder"
              style={styles.grow}
            />
          </View>
        </Card>
      </View>

      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}

      <ActionButton label="Save" onPress={() => void save()} />
      <Button label="Delete folder (keeps its lists)" icon="trash" variant="danger" onPress={() => void remove()} style={styles.delete} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  form: {
    gap: Spacing.four,
    paddingBottom: Spacing.five,
  },
  group: {
    overflow: 'hidden',
    gap: 0,
  },
  none: {
    padding: Spacing.three,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    borderBottomWidth: 1,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: Spacing.three,
  },
  grow: {
    flex: 1,
  },
  delete: {
    alignSelf: 'center',
  },
  section: {
    gap: Spacing.two,
  },
});
