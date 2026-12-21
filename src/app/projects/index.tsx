import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { choiceStyles } from '@/components/choice';
import { ProjectForm } from '@/components/project-forms';
import { ProjectRow } from '@/components/project-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useProjectHealth } from '@/hooks/use-project-health';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { countLine, type Goal, projectSections } from '@/lib/projects';
import { formatDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/list');
}

function GoalLink({ goal, children }: { goal: Goal; children?: React.ReactNode }) {
  return (
    <Pressable role="link" accessibilityHint="Opens the goal" onPress={() => router.push(`/goals/${goal.id}` as never)}>
      <ThemedText type="smallBold">{goal.name} ›</ThemedText>
      {children}
    </Pressable>
  );
}

/** Active projects under their goals with their health (S-25), then what is completed. */
export default function ProjectsScreen() {
  const theme = useTheme();
  const now = useNow();
  const { projects, goals, loaded } = useTasks();
  const health = useProjectHealth(now);
  const [creating, setCreating] = useState<'project' | 'goal' | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const { sections, completedGoals, completedProjects } = projectSections(projects, goals, health);
  const completed = completedGoals.length + completedProjects.length;

  return (
    <TaskScreen
      header={
        <View style={styles.header}>
          <Pressable role="link" onPress={goBack}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              ‹ Lists
            </ThemedText>
          </Pressable>
          <ThemedText type="subtitle">Projects</ThemedText>
        </View>
      }>
      {creating ? (
        <ProjectForm key={creating} kind={creating} row={null} onDone={() => setCreating(null)} />
      ) : (
        <View style={[choiceStyles.choices, styles.links]}>
          {(['project', 'goal'] as const).map((kind) => (
            <Pressable key={kind} role="button" hitSlop={8} onPress={() => setCreating(kind)}>
              <ThemedText type="small" style={{ color: theme.accent }}>
                + New {kind}
              </ThemedText>
            </Pressable>
          ))}
        </View>
      )}

      {loaded && sections.length === 0 && !creating ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">No active projects</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            A project groups tasks and shows whether they will be done by its deadline.
          </ThemedText>
        </ThemedView>
      ) : null}

      {sections.map(({ goal, projects: inGoal }) => (
        <View key={goal?.id ?? 'none'} style={styles.section}>
          {goal ? (
            <GoalLink goal={goal}>
              <ThemedText type="small" themeColor="textSecondary">
                {[
                  ...(goal.completedAt ? ['Completed'] : []),
                  ...(goal.targetOn ? [`Target ${formatDay(goal.targetOn, null, now)}`] : []),
                  countLine(inGoal, health),
                ].join(' · ')}
              </ThemedText>
            </GoalLink>
          ) : (
            <View>
              <ThemedText type="smallBold">No goal</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {countLine(inGoal, health)}
              </ThemedText>
            </View>
          )}
          {inGoal.map((p) => (
            <ProjectRow key={p.id} project={p} health={health(p)} />
          ))}
        </View>
      ))}

      {completed > 0 ? (
        <View style={styles.section}>
          <Pressable role="button" aria-expanded={showCompleted} onPress={() => setShowCompleted((v) => !v)}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              {showCompleted ? '▾' : '▸'} Completed · {completed}
            </ThemedText>
          </Pressable>
          {showCompleted ? (
            <>
              {completedGoals.map((g) => (
                <GoalLink key={g.id} goal={g}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Goal
                  </ThemedText>
                </GoalLink>
              ))}
              {completedProjects.map((p) => (
                <ProjectRow key={p.id} project={p} health={null} />
              ))}
            </>
          ) : null}
        </View>
      ) : null}
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  links: {
    gap: Spacing.four,
    paddingVertical: Spacing.one,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
  empty: {
    gap: Spacing.one,
    marginTop: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
