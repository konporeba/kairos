import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { fetchNoteVersions, type NoteVersion, VERSION_SOURCE_LABEL } from '@/lib/note-history-api';
import { formatDay, localDay } from '@/lib/tasks';

/** The first lines of a version, for the list. */
function preview(notes: string): string {
  const lines = notes.split('\n').filter((l) => l.trim() !== '');
  const shown = lines.slice(0, 3).join('\n');
  return shown.length > 240 ? `${shown.slice(0, 240)}…` : lines.length > 3 ? `${shown}\n…` : shown;
}

function when(iso: string, now: Date): string {
  const at = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return formatDay(localDay(at), `${pad(at.getHours())}:${pad(at.getMinutes())}`, now);
}

function Link({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable role="button" hitSlop={6} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <ThemedText type="small" themeColor={disabled ? 'textSecondary' : undefined} style={disabled ? undefined : { color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

/**
 * "Earlier versions" under the notes (S-15): texts an edit replaced or that lost to a later edit,
 * read from the server when opened. Restore puts one back as an ordinary edit, so the current
 * text becomes an earlier version in turn. Online only.
 */
export function NoteHistory({
  taskId,
  offline,
  onRestore,
}: {
  taskId: string;
  offline: boolean;
  /** Saves the text as the notes; answers why it couldn't, or null. */
  onRestore: (notes: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<NoteVersion[] | null | 'loading'>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = () => {
    setVersions('loading');
    setReload((n) => n + 1);
  };

  useEffect(() => {
    if (!open || offline) return;
    const controller = new AbortController();
    void fetchNoteVersions(taskId, controller.signal).then((found) => {
      if (!controller.signal.aborted) setVersions(found);
    });
    return () => controller.abort();
  }, [open, offline, taskId, reload]);

  if (!open)
    return (
      <Link
        label="Earlier versions"
        onPress={() => {
          setVersions('loading');
          setOpen(true);
        }}
      />
    );

  const now = new Date();
  async function restore(v: NoteVersion) {
    setMessage(null);
    const failed = await onRestore(v.notes);
    if (failed) return setMessage(failed);
    setMessage(`Restored the version from ${when(v.createdAt, now)}. The text it replaced is kept here once it syncs.`);
    refresh();
  }

  return (
    <View style={styles.section} role="region" accessibilityLabel="Earlier versions of the notes">
      <View style={styles.head}>
        <ThemedText type="smallBold">Earlier versions</ThemedText>
        <Link label="Hide" onPress={() => setOpen(false)} />
      </View>
      {offline ? (
        <ThemedText type="small" themeColor="textSecondary">
          Earlier versions need a connection.
        </ThemedText>
      ) : versions === 'loading' ? (
        <ThemedText type="small" themeColor="textSecondary">
          Loading…
        </ThemedText>
      ) : versions === null ? (
        <View style={styles.row}>
          <ThemedText type="small" themeColor="textSecondary">
            Couldn&apos;t load earlier versions.
          </ThemedText>
          <Link label="Try again" onPress={refresh} />
        </View>
      ) : versions.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No earlier versions yet. When the notes are replaced, the earlier text shows here.
        </ThemedText>
      ) : (
        versions.map((v) => (
          <View key={v.id} style={styles.version}>
            <ThemedText type="small" themeColor="textSecondary">
              {when(v.createdAt, now)} · {VERSION_SOURCE_LABEL[v.source]}
            </ThemedText>
            <ThemedText type="small">{preview(v.notes)}</ThemedText>
            <Link label="Restore" onPress={() => void restore(v)} />
          </View>
        ))
      )}
      {message ? (
        <ThemedText type="small" role="status" themeColor="textSecondary">
          {message}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  head: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.two,
    alignItems: 'center',
  },
  version: {
    gap: Spacing.one,
  },
});
