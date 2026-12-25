import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { choiceStyles } from '@/components/choice';
import { ProjectForm } from '@/components/project-forms';
import { ProjectRow } from '@/components/project-row';
import { TaskScreen } from '@/components/task-screen';
import { ThemedText } from '@/components/themed-text';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Button } from '@/components/button';
import { EmptyState } from '@/components/section-header';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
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
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      accessibilityHint="Opens the goal"
      onPress={() => router.push(`/goals/${goal.id}` as never)}
      style={(state) => [styles.goal, (state as { hovered?: boolean }).hovered ? { opacity: 0.8 } : null]}>
      <View style={[styles.goalIcon, { backgroundColor: goal.completedAt ? theme.backgroundSelected : theme.q2Soft }]}>
        <Icon name="target" size={18} color={goal.completedAt ? 'textSecondary' : 'q2'} />
      </View>
      <View style={styles.goalText}>
        <ThemedText type="headline" numberOfLines={2}>
          {goal.name}
        </ThemedText>
        {children}
      </View>
      <Icon name="chevronRight" size={18} color="textSecondary" />
    </Pressable>
  );
}

/** Active projects under their goals with their health (S-25), then what is completed. */
export default function ProjectsScreen() {
  const now = useNow();
  const theme = useTheme();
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
          <BackButton label="Back to Lists" onPress={goBack} />
          <ScreenTitle kicker="Projects" title="Projects, on track." marked="on track." />
        </View>
      }>
      {creating ? (
        <ProjectForm key={creating} kind={creating} row={null} onDone={() => setCreating(null)} />
      ) : (
        <View style={[choiceStyles.choices, styles.links]}>
          {(['project', 'goal'] as const).map((kind) => (
            <Button key={kind} label={`New ${kind}`} icon={kind === 'goal' ? 'target' : 'briefcase'} size="sm" variant="secondary" onPress={() => setCreating(kind)} />
          ))}
        </View>
      )}

      {loaded && sections.length === 0 && !creating ? (
        <EmptyState icon="briefcase" title="No active projects" hint="A project groups tasks and shows whether they will be done by its deadline." />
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
            <View style={styles.goal}>
              <View style={[styles.goalIcon, { backgroundColor: theme.backgroundSelected }]}>
                <Icon name="briefcase" size={18} color="textSecondary" />
              </View>
              <View style={styles.goalText}>
                <ThemedText type="headline">No goal</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {countLine(inGoal, health)}
                </ThemedText>
              </View>
            </View>
          )}
          <Card padded={false} style={styles.group}>
            {inGoal.map((p, i) => (
              <ProjectRow key={p.id} project={p} health={health(p)} last={i === inGoal.length - 1} />
            ))}
          </Card>
        </View>
      ))}

      {completed > 0 ? (
        <View style={styles.section}>
          <Button
            label={`Completed · ${completed}`}
            icon={showCompleted ? 'chevronDown' : 'chevronRight'}
            size="sm"
            variant="ghost"
            aria-expanded={showCompleted}
            onPress={() => setShowCompleted((v) => !v)}
            style={styles.toggle}
          />
          {showCompleted ? (
            <>
              {completedGoals.map((g) => (
                <GoalLink key={g.id} goal={g}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Goal · completed
                  </ThemedText>
                </GoalLink>
              ))}
              {completedProjects.length > 0 ? (
                <Card padded={false} style={styles.group}>
                  {completedProjects.map((p, i) => (
                    <ProjectRow key={p.id} project={p} health={null} last={i === completedProjects.length - 1} />
                  ))}
                </Card>
              ) : null}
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
    gap: Spacing.two,
    paddingTop: Spacing.four,
  },
  goal: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  goalIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  goalText: {
    flex: 1,
    gap: 2,
  },
  group: {
    overflow: 'hidden',
    gap: 0,
  },
  toggle: {
    alignSelf: 'flex-start',
    marginLeft: -Spacing.two,
  },
  empty: {
    gap: Spacing.one,
    marginTop: Spacing.three,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
