import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { RereadSheet } from '@/components/reread-sheet';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { TaskGroup } from '@/components/task-group';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { NOTE_STATUS_LABEL, noteDay, tasksFromNote } from '@/lib/meeting-notes';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/meeting-notes');
}

/**
 * One meeting (S-12): its summary and notes (as text), who was there, a link to Wispr, and the
 * tasks made from it; Re-read offers items the first read missed.
 */
export default function MeetingNoteScreen() {
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { meetingNotes, tasks, loaded } = useTasks();
  const now = useNow();
  const [linkError, setLinkError] = useState<string | null>(null);
  const note = meetingNotes.find((n) => n.id === id);
  const made = note ? tasksFromNote(note.id, tasks) : [];

  async function openInWispr(url: string) {
    try {
      await Linking.openURL(url);
      setLinkError(null);
    } catch {
      setLinkError("Couldn't open Wispr Flow.");
    }
  }

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <BackButton label="Back to Meetings" onPress={goBack} />
          <ScreenTitle kicker="Meeting" title={note?.title ?? (loaded ? 'Meeting not found' : '')} />
          {note ? (
            <ThemedText type="small" themeColor="textSecondary">
              {noteDay(note, now)} · {note.origin === 'paste' ? 'Pasted notes' : 'Wispr Flow'} · {NOTE_STATUS_LABEL[note.status]}
            </ThemedText>
          ) : null}
        </View>
      }>
      {!note ? (
        loaded ? (
          <ThemedText type="small" themeColor="textSecondary">
            It may not have synced to this device yet. This device keeps the last 90 days of meetings.
          </ThemedText>
        ) : null
      ) : (
        <View style={styles.body}>
          <View style={styles.section}>
            <ThemedText type="smallBold">
              Tasks from this meeting
              <ThemedText type="small" themeColor="textSecondary">{` · ${made.length}`}</ThemedText>
            </ThemedText>
            {made.length > 0 ? (
              <TaskGroup>
                {made.map((task) => (
                  <TaskRow key={task.id} task={task} now={now} />
                ))}
              </TaskGroup>
            ) : null}
            {made.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                {note.status === 'pending'
                  ? 'Its action items are being read.'
                  : note.status === 'failed'
                    ? "The AI couldn't read it: go through the summary below."
                    : 'No action items were found.'}
              </ThemedText>
            ) : null}
          </View>

          {note.attendees.length > 0 ? (
            <View style={styles.section}>
              <ThemedText type="smallBold">Who was there</ThemedText>
              <ThemedText type="small">{note.attendees.map((a) => a.name).join(', ')}</ThemedText>
            </View>
          ) : null}

          {note.shareLink ? (
            <View style={styles.section}>
              <ActionButton label="Open in Wispr" variant="secondary" onPress={() => void openInWispr(note.shareLink as string)} />
              {linkError ? (
                <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
                  {linkError}
                </ThemedText>
              ) : null}
            </View>
          ) : null}

          <ThemedView type="backgroundElement" style={styles.text}>
            <ThemedText type="smallBold">{note.origin === 'paste' ? 'Notes' : 'Summary'}</ThemedText>
            <ThemedText type="small" selectable>
              {note.summary || 'No summary.'}
            </ThemedText>
          </ThemedView>

          {note.notes ? (
            <ThemedView type="backgroundElement" style={styles.text}>
              <ThemedText type="smallBold">Your notes</ThemedText>
              <ThemedText type="small" selectable>
                {note.notes}
              </ThemedText>
            </ThemedView>
          ) : null}

          {note.pending ? (
            <ThemedText type="small" themeColor="textSecondary">
              Saved on this device; it is read once it syncs.
            </ThemedText>
          ) : note.status === 'pending' ? (
            // Until the first read lands, Re-read's items would not count as existing and the
            // import would create them again.
            <ThemedText type="small" themeColor="textSecondary">
              Its action items are being read.
            </ThemedText>
          ) : (
            <RereadSheet noteId={note.id} />
          )}
        </View>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  body: {
    gap: Spacing.four,
  },
  section: {
    gap: Spacing.one,
  },
  text: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
