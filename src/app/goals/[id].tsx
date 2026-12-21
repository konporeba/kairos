import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CompleteControl } from '@/components/complete-control';
import { ProjectForm } from '@/components/project-forms';
import { ProjectRow } from '@/components/project-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { showUndo } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useProjectHealth } from '@/hooks/use-project-health';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { countLine, type Goal, isActive, sortProjects } from '@/lib/projects';
import { formatDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/projects' as never);
}

/** One goal (S-25) with its projects and their health; a goal has no health of its own. */
export default function GoalScreen() {
  const theme = useTheme();
  const now = useNow();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { goals, projects, loaded, completeGoal, reopenGoal, removeGoal, restoreGoal } = useTasks();
  const health = useProjectHealth(now);
  const [editing, setEditing] = useState(false);

  const goal = goals.find((g) => g.id === id && !g.deletedAt);
  const own = goal ? projects.filter((p) => p.goalId === goal.id && !p.deletedAt) : [];
  const active = sortProjects(own.filter(isActive), health);
  const completed = sortProjects(own.filter((p) => p.completedAt), health);

  async function remove(row: Goal) {
    await removeGoal(row.id);
    showUndo(`Deleted goal "${row.name}"`, () => void restoreGoal(row.id));
    goBack();
  }

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <View style={styles.topRow}>
            <Pressable role="link" onPress={goBack}>
              <ThemedText type="small" style={{ color: theme.accent }}>
                ‹ Projects
              </ThemedText>
            </Pressable>
            {goal && !editing ? (
              <Pressable role="button" onPress={() => setEditing(true)}>
                <ThemedText type="small" style={{ color: theme.accent }}>
                  Edit
                </ThemedText>
              </Pressable>
            ) : null}
          </View>
          <ThemedText type="subtitle">{goal?.name ?? 'Goal'}</ThemedText>
          {goal && !editing ? (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                {[
                  ...(goal.completedAt ? ['Completed'] : []),
                  ...(goal.targetOn ? [`Target ${formatDay(goal.targetOn, null, now)}`] : []),
                  countLine(active, health),
                ].join(' · ')}
              </ThemedText>
              <CompleteControl
                kind="goal"
                completed={goal.completedAt !== null}
                question={
                  active.length > 0
                    ? `${active.length} ${active.length === 1 ? 'project is still active. It stays' : 'projects are still active. They stay'} active.`
                    : null
                }
                onComplete={async () => {
                  await completeGoal(goal.id);
                  showUndo(`Completed "${goal.name}"`, () => void reopenGoal(goal.id));
                }}
                onReopen={() => reopenGoal(goal.id)}
              />
            </>
          ) : null}
        </View>
      }>
      {!goal ? (
        loaded ? (
          <ThemedView type="backgroundElement" style={styles.empty}>
            <ThemedText type="smallBold">Goal not found</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              It may have been deleted on another device.
            </ThemedText>
          </ThemedView>
        ) : null
      ) : editing ? (
        <ProjectForm key={goal.id} kind="goal" row={goal} onDone={() => setEditing(false)} onDelete={() => remove(goal)} />
      ) : (
        <>
          {active.map((p) => (
            <ProjectRow key={p.id} project={p} health={health(p)} />
          ))}
          {own.length === 0 ? (
            <ThemedView type="backgroundElement" style={styles.empty}>
              <ThemedText type="smallBold">No projects yet</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Open a project and tap Edit to put it in this goal.
              </ThemedText>
            </ThemedView>
          ) : null}
          {completed.length > 0 ? (
            <View style={styles.section}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                Completed
              </ThemedText>
              {completed.map((p) => (
                <ProjectRow key={p.id} project={p} health={null} />
              ))}
            </View>
          ) : null}
        </>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
});
