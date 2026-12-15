import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showUndo } from '@/components/undo-toast';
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
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { folders, loaded } = useTasks();
  const folder = folders.find((f) => f.id === id && !f.deletedAt);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <Pressable role="link" onPress={goBack}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ‹ Lists
          </ThemedText>
        </Pressable>
        {!loaded ? null : folder ? (
          <FolderEditor key={folder.id} folder={folder} />
        ) : (
          <View style={styles.section}>
            <ThemedText type="subtitle">Folder not found</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              It may have been deleted on another device.
            </ThemedText>
          </View>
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
      <View style={styles.section}>
        <ThemedText type="smallBold">Folder name</ThemedText>
        <ThemedTextInput value={name} onChangeText={setName} accessibilityLabel="Folder name" />
      </View>

      <View style={styles.section}>
        <ThemedText type="smallBold">Lists in this folder</ThemedText>
        {inFolder.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">
            None yet
          </ThemedText>
        ) : (
          inFolder.map((l) => <ThemedText key={l.id}>{l.name}</ThemedText>)
        )}
        <ThemedTextInput
          value={newList}
          onChangeText={setNewList}
          onSubmitEditing={() => void addList()}
          placeholder="Add a list — type a name, then Enter"
          accessibilityLabel="New list in this folder"
        />
      </View>

      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}

      <ActionButton label="Save" onPress={() => void save()} />
      <ActionButton label="Delete folder (keeps its lists)" variant="secondary" onPress={() => void remove()} />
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
  section: {
    gap: Spacing.two,
  },
});
