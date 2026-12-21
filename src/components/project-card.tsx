import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ProjectHealthLine } from '@/components/project-row';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useProjectHealth } from '@/hooks/use-project-health';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { DayPlanResult } from '@/lib/day-plan';
import { projectsInTrouble, troubleHeadline } from '@/lib/projects';
import type { PendingTask } from '@/lib/tasks';

/** Projects shown on Today; the rest are on the projects screen. */
const SHOWN = 3;

/** Projects at risk or stalled, on Today (S-25, FR-017). Nothing is rendered when all are on track. */
export function ProjectCard({ now, plan }: { now: Date; plan: DayPlanResult<PendingTask> }) {
  const theme = useTheme();
  const { projects } = useTasks();
  const health = useProjectHealth(now, plan);
  const troubled = useMemo(() => projectsInTrouble(projects, health), [projects, health]);
  if (troubled.length === 0) return null;

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.accent }]}>
      {/* Only the headline is announced; the reasons below may change every minute. */}
      <View accessibilityRole="alert">
        <ThemedText type="smallBold">{troubleHeadline(troubled)}</ThemedText>
      </View>
      {troubled.slice(0, SHOWN).map(({ project, health: own }) => (
        <Pressable
          key={project.id}
          role="link"
          accessibilityHint="Opens the project"
          onPress={() => router.push(`/projects/${project.id}` as never)}>
          <ThemedText type="small" numberOfLines={2}>
            {project.name}
          </ThemedText>
          <ProjectHealthLine health={own} />
        </Pressable>
      ))}
      {troubled.length > SHOWN ? (
        <Pressable role="link" accessibilityHint="Opens all projects" hitSlop={8} onPress={() => router.push('/projects' as never)}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            {troubled.length - SHOWN} more
          </ThemedText>
        </Pressable>
      ) : null}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
});
