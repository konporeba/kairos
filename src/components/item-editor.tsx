import { useState } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button } from '@/components/button';
import { Choice, choiceStyles } from '@/components/choice';
import { Icon } from '@/components/icon';
import { TAG_SWATCH } from '@/components/tag-chip';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showActions, showUndo } from '@/components/undo-toast';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { iconFor, PICKER_ICONS } from '@/lib/list-icons';
import type { List } from '@/lib/lists';
import type { Tag } from '@/lib/tags';
import { webOnly } from '@/lib/web-style';

const COLOURS = Object.keys(TAG_SWATCH);

/**
 * A list's or tag's settings, as TickTick's right-click "Edit": name, interface icon, colour,
 * the folder (lists), and Delete with Undo (a list's tasks go to the Inbox; a tag leaves its
 * tasks). Saves once, on Save.
 */
export function ItemEditor({ kind, item, onDone, onDeleted }: { kind: 'list' | 'tag'; item: List | Tag; onDone: () => void; onDeleted?: () => void }) {
  const theme = useTheme();
  const { folders, updateList, removeList, restoreList, updateTag, removeTag, restoreTag } = useTasks();
  const [name, setName] = useState(item.name);
  const [icon, setIcon] = useState<string>(iconFor(item, kind));
  const [colour, setColour] = useState<string | null>(item.colour ?? null);
  const list = kind === 'list' ? (item as List) : null;
  const liveFolders = folders.filter((f) => !f.deletedAt).sort((a, b) => a.name.localeCompare(b.name));
  const currentFolder = list && liveFolders.some((f) => f.id === list.folderId) ? list.folderId : null;
  const [folderId, setFolderId] = useState<string | null>(currentFolder);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return setError(`A ${kind} needs a name.`);
    const fields: Record<string, string | null> = {};
    if (trimmed !== item.name) fields.name = trimmed;
    // Only a changed icon is stored; one left as guessed stays a guess (it follows the name).
    if (icon !== iconFor(item, kind)) fields.icon = icon;
    if (colour !== (item.colour ?? null)) fields.colour = colour;
    if (list && folderId !== currentFolder) fields.folder_id = folderId;
    try {
      if (Object.keys(fields).length > 0) {
        if (kind === 'list') await updateList(item.id, fields);
        else await updateTag(item.id, fields);
      }
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function remove() {
    try {
      if (kind === 'list') {
        const moved = await removeList(item.id);
        showUndo(`Deleted list "${item.name}"${moved.length ? ` · ${moved.length} ${moved.length === 1 ? 'task' : 'tasks'} moved to Inbox` : ''}`, () => void restoreList(item.id, moved));
      } else {
        await removeTag(item.id);
        showUndo(`Deleted tag "${item.name}"`, () => void restoreTag(item.id));
      }
      onDone();
      onDeleted?.();
    } catch {
      showActions("Couldn't delete on this device. Try again.", []);
    }
  }

  return (
    <View style={styles.editor}>
      <ThemedTextInput value={name} onChangeText={setName} accessibilityLabel={`${kind === 'list' ? 'List' : 'Tag'} name`} onSubmitEditing={() => void save()} />

      <ThemedText type="kicker" themeColor="textTertiary">
        Icon
      </ThemedText>
      <View style={styles.grid} role="radiogroup" accessibilityLabel="Icon">
        {PICKER_ICONS.map((name) => {
          const on = icon === name;
          return (
            <Pressable
              key={name}
              role="radio"
              aria-checked={on}
              accessibilityLabel={name}
              onPress={() => setIcon(name)}
              style={(state) => [
                styles.iconCell,
                { backgroundColor: on ? theme.accentSoft : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent', borderColor: on ? theme.accent : 'transparent' },
                webOnly<ViewStyle>({ cursor: 'pointer' }),
              ]}>
              <Icon name={name} size={18} color={on ? theme.accent : colour ? TAG_SWATCH[colour] : theme.textSecondary} />
            </Pressable>
          );
        })}
      </View>

      <ThemedText type="kicker" themeColor="textTertiary">
        Colour
      </ThemedText>
      <View style={styles.swatches} role="radiogroup" accessibilityLabel="Colour">
        <Pressable
          role="radio"
          aria-checked={colour === null}
          accessibilityLabel="No colour"
          onPress={() => setColour(null)}
          style={[styles.swatch, { borderColor: colour === null ? theme.text : theme.border, backgroundColor: theme.backgroundSelected }]}>
          <Icon name="x" size={12} color={theme.textTertiary} />
        </Pressable>
        {COLOURS.map((c) => (
          <Pressable
            key={c}
            role="radio"
            aria-checked={colour === c}
            accessibilityLabel={c}
            onPress={() => setColour(c)}
            style={[styles.swatch, { backgroundColor: TAG_SWATCH[c], borderColor: colour === c ? theme.text : 'transparent' }]}
          />
        ))}
      </View>

      {list && liveFolders.length > 0 ? (
        <>
          <ThemedText type="kicker" themeColor="textTertiary">
            Folder
          </ThemedText>
          <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Folder">
            <Choice label="No folder" selected={folderId === null} onPress={() => setFolderId(null)} />
            {liveFolders.map((f) => (
              <Choice key={f.id} label={f.name} selected={folderId === f.id} onPress={() => setFolderId(f.id)} />
            ))}
          </View>
        </>
      ) : null}

      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={styles.actions}>
        <Button label={`Delete ${kind}`} icon="trash" size="sm" variant="danger" onPress={() => void remove()} />
        <View style={styles.flex} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={onDone} />
        <Button label="Save" icon="check" size="sm" variant="primary" onPress={() => void save()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  editor: {
    gap: Spacing.two,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2,
  },
  iconCell: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.sm,
    borderWidth: 1,
  },
  swatches: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  swatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  flex: {
    flex: 1,
  },
});
