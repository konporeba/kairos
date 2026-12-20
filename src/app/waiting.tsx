import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { localDay } from '@/lib/tasks';
import { waitingGroups } from '@/lib/waiting';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

/**
 * Everything others owe the owner (S-11): open waiting tasks by person, the people with late
 * follow-ups first.
 */
export default function WaitingScreen() {
  const theme = useTheme();
  const { tasks, loaded } = useTasks();
  const now = useNow();
  const today = localDay(now);
  const groups = useMemo(() => waitingGroups(tasks, today), [tasks, today]);

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <Pressable role="link" onPress={goBack}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              ‹ Lists
            </ThemedText>
          </Pressable>
          <ThemedText type="subtitle">Waiting</ThemedText>
        </View>
      }>
      {groups.map((group) => (
        <View key={group.person} style={styles.section}>
          <ThemedText type="smallBold">
            {group.person}
            <ThemedText type="small" themeColor="textSecondary">
              {` · ${group.tasks.length}`}
              {group.late > 0 ? ` · ${group.late} to follow up` : ''}
            </ThemedText>
          </ThemedText>
          {group.tasks.map((task) => (
            <TaskRow key={task.id} task={task} now={now} />
          ))}
        </View>
      ))}
      {loaded && groups.length === 0 ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">Nobody owes you anything</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Open a task and fill in “Waiting for” to track it here.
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
  section: {
    gap: Spacing.one,
    paddingBottom: Spacing.three,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
