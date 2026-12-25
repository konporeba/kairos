import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState } from '@/components/section-header';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { Pill } from '@/components/pill';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { NOTE_STATUS_LABEL, noteDay, notesByDate, tasksFromNote } from '@/lib/meeting-notes';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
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
          <BackButton label="Back" onPress={goBack} rail />
          <ScreenTitle kicker="Meetings" title="From talk to tasks." marked="to tasks." />
          <Button label="Paste notes" size="sm" variant="soft" icon="notes" role="link" onPress={() => router.push('/meeting-notes/new')} style={styles.paste} />
        </View>
      }>
      {notes.length > 0 ? (
        <Card padded={false} style={styles.group}>
          {notes.map((note, i) => {
            const count = tasksFromNote(note.id, tasks).length;
            const status = NOTE_STATUS_LABEL[note.status];
            const failed = note.status === 'failed';
            return (
              <Pressable
                key={note.id}
                role="link"
                accessibilityLabel={`${note.title}, ${noteDay(note, now)}, ${count} ${count === 1 ? 'task' : 'tasks'}, ${status}`}
                onPress={() => router.push({ pathname: '/meeting-notes/[id]', params: { id: note.id } })}
                style={(state) => [
                  styles.row,
                  { borderBottomColor: i === notes.length - 1 ? 'transparent' : theme.border },
                  (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
                ]}>
                <View style={[styles.icon, { backgroundColor: failed ? theme.dangerSoft : theme.q2Soft }]}>
                  <Icon name={note.origin === 'paste' ? 'notes' : 'users'} size={16} color={failed ? 'danger' : 'q2'} />
                </View>
                <View style={styles.grow}>
                  <ThemedText numberOfLines={1}>{note.title}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {noteDay(note, now)} · {count} {count === 1 ? 'task' : 'tasks'}
                    {note.origin === 'paste' ? ' · pasted' : ''}
                  </ThemedText>
                </View>
                <Pill label={status} tone={failed ? 'danger' : 'neutral'} />
              </Pressable>
            );
          })}
        </Card>
      ) : null}
      {loaded && notes.length === 0 ? (
        <EmptyState icon="users" title="No meetings yet" hint="Connect Wispr Flow on Account: action items from your Notetaker meetings show up here as tasks." />
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  paste: {
    alignSelf: 'flex-start',
  },
  group: {
    overflow: 'hidden',
    gap: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three,
    borderBottomWidth: 1,
  },
  icon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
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
