import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { NOTE_STATUS_LABEL, noteDay, notesByDate, tasksFromNote } from '@/lib/meeting-notes';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

/** Every meeting read from Wispr Flow or pasted (S-12), newest first, with what came from it. */
export default function MeetingNotesScreen() {
  const theme = useTheme();
  const { meetingNotes, tasks, loaded } = useTasks();
  const now = useNow();
  const notes = useMemo(() => notesByDate(meetingNotes), [meetingNotes]);

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <Pressable role="link" onPress={goBack}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              ‹ Back
            </ThemedText>
          </Pressable>
          <View style={styles.titleRow}>
            <ThemedText type="subtitle">Meetings</ThemedText>
            <Pressable role="link" onPress={() => router.push('/meeting-notes/new')}>
              <ThemedText type="smallBold" style={{ color: theme.accent }}>
                + Paste notes
              </ThemedText>
            </Pressable>
          </View>
        </View>
      }>
      {notes.map((note) => {
        const count = tasksFromNote(note.id, tasks).length;
        const status = NOTE_STATUS_LABEL[note.status];
        return (
          <Pressable
            key={note.id}
            role="link"
            accessibilityLabel={`${note.title}, ${noteDay(note, now)}, ${count} ${count === 1 ? 'task' : 'tasks'}, ${status}`}
            onPress={() => router.push({ pathname: '/meeting-notes/[id]', params: { id: note.id } })}
            style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
            <View style={styles.grow}>
              <ThemedText numberOfLines={1}>{note.title}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {noteDay(note, now)} · {count} {count === 1 ? 'task' : 'tasks'}
                {note.origin === 'paste' ? ' · pasted' : ''}
              </ThemedText>
            </View>
            <ThemedText
              type="small"
              themeColor={note.status === 'failed' ? undefined : 'textSecondary'}
              style={note.status === 'failed' ? { color: theme.accent } : undefined}>
              {status}
            </ThemedText>
          </Pressable>
        );
      })}
      {loaded && notes.length === 0 ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">No meetings yet</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Connect Wispr Flow on Account: action items from your Notetaker meetings show up here as tasks.
          </ThemedText>
        </ThemedView>
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  grow: {
    flex: 1,
    gap: Spacing.half,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
