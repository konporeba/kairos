import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { noteLabel } from '@/lib/meeting-notes';
import { mergedSources } from '@/lib/merged-sources';
import type { Task } from '@/lib/tasks';

/**
 * Where a task came from: a meeting (S-12), "From: Weekly sync · 20 Dec", the words it came from,
 * and a link to the meeting card; a photo capture (S-14), "From a photo" (the photo is in its
 * attachments). Nothing for other tasks. The quote is shown as text only. A task others were
 * merged into (S-16) adds "Also from: <meeting> · a photo · “<title>”".
 */
export function TaskSource({ task }: { task: Pick<Task, 'id' | 'meetingNoteId' | 'sourceQuote' | 'captureKind'> }) {
  const theme = useTheme();
  const { meetingNotes, taskHistory } = useTasks();
  const also = mergedSources(task, taskHistory, meetingNotes, new Date());
  const alsoLine =
    also.length > 0 ? (
      <ThemedText type="small" themeColor="textSecondary">
        Also from: {also.join(' · ')}
      </ThemedText>
    ) : null;
  if (!task.meetingNoteId && task.captureKind === 'photo') {
    return (
      <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Where this task came from">
        <ThemedText type="small">From a photo</ThemedText>
        {alsoLine}
      </View>
    );
  }
  if (!task.meetingNoteId) {
    return alsoLine ? (
      <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Where this task came from">
        {alsoLine}
      </View>
    ) : null;
  }
  const note = meetingNotes.find((n) => n.id === task.meetingNoteId);
  const label = note ? noteLabel(note, new Date()) : 'a meeting';

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Where this task came from">
      <Pressable
        role="link"
        accessibilityHint="Opens the meeting"
        onPress={() => router.push({ pathname: '/meeting-notes/[id]', params: { id: task.meetingNoteId as string } })}>
        <ThemedText type="small">
          From: <ThemedText type="smallBold" style={{ color: theme.accent }}>{label}</ThemedText>
        </ThemedText>
      </Pressable>
      {task.sourceQuote ? (
        <ThemedText type="small" themeColor="textSecondary" accessibilityLabel={`Quote: ${task.sourceQuote}`}>
          “{task.sourceQuote}”
        </ThemedText>
      ) : null}
      {alsoLine}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
