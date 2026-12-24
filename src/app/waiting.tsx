import { router } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState, SectionHeader } from '@/components/section-header';
import { TaskGroup } from '@/components/task-group';
import { Pill } from '@/components/pill';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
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
  const { tasks, loaded } = useTasks();
  const now = useNow();
  const today = localDay(now);
  const groups = useMemo(() => waitingGroups(tasks, today), [tasks, today]);

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <BackButton label="Back to Lists" onPress={goBack} />
          <ScreenTitle kicker="Waiting for" title="What others owe you." marked="owe you." />
        </View>
      }>
      {groups.map((group) => (
        <View key={group.person} style={styles.section}>
          <SectionHeader
            title={group.person}
            icon="user"
            count={group.tasks.length}
            right={group.late > 0 ? <Pill label={`${group.late} to follow up`} tone="warning" icon="bell" /> : undefined}
          />
          {group.tasks.length > 0 ? (
            <TaskGroup>
              {group.tasks.map((task) => (
                <TaskRow key={task.id} task={task} now={now} />
              ))}
            </TaskGroup>
          ) : null}
        </View>
      ))}
      {loaded && groups.length === 0 ? (
        <EmptyState icon="hourglass" title="Nobody owes you anything" hint="Open a task and fill in “Waiting for” to track it here." />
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
