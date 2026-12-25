import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CompleteControl } from '@/components/complete-control';
import { ProjectForm } from '@/components/project-forms';
import { ProjectRow } from '@/components/project-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { showUndo } from '@/components/undo-toast';
import { Button } from '@/components/button';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { EmptyState } from '@/components/section-header';
import { Card } from '@/components/card';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useProjectHealth } from '@/hooks/use-project-health';
import { useTasks } from '@/hooks/use-tasks';
import { countLine, type Goal, isActive, sortProjects } from '@/lib/projects';
import { formatDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/projects' as never);
}

/** One goal (S-25) with its projects and their health; a goal has no health of its own. */
export default function GoalScreen() {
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
            <BackButton label="Back to Projects" onPress={goBack} />
            {goal && !editing ? (
              <Button label="Edit" size="sm" variant="ghost" icon="pencil" onPress={() => setEditing(true)} />
            ) : null}
          </View>
          <ScreenTitle kicker="Goal" title={goal?.name ?? 'Goal'} />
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
          <EmptyState icon="search" title="Goal not found" hint="It may have been deleted on another device." />
        ) : null
      ) : editing ? (
        <ProjectForm key={goal.id} kind="goal" row={goal} onDone={() => setEditing(false)} onDelete={() => remove(goal)} />
      ) : (
        <>
          {active.length > 0 ? (
            <Card padded={false} style={styles.group}>
              {active.map((p, i) => (
                <ProjectRow key={p.id} project={p} health={health(p)} last={i === active.length - 1} />
              ))}
            </Card>
          ) : null}
          {own.length === 0 ? (
            <EmptyState icon="briefcase" title="No projects yet" hint="Open a project and tap Edit to put it in this goal." />
          ) : null}
          {completed.length > 0 ? (
            <View style={styles.section}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                Completed
              </ThemedText>
              <Card padded={false} style={styles.group}>
                {completed.map((p, i) => (
                  <ProjectRow key={p.id} project={p} health={null} last={i === completed.length - 1} />
                ))}
              </Card>
            </View>
          ) : null}
        </>
      )}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  group: {
    overflow: 'hidden',
    gap: 0,
  },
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
