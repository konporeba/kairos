import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { NoticeCard } from '@/components/notice-card';
import { ProjectHealthLine } from '@/components/project-row';
import { ThemedText } from '@/components/themed-text';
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
    <NoticeCard
      icon="briefcase"
      tone="warning"
      // Only the headline is announced; the reasons below may change every minute.
      title={
        <View accessibilityRole="alert">
          <ThemedText type="smallBold">{troubleHeadline(troubled)}</ThemedText>
        </View>
      }>
      {troubled.slice(0, SHOWN).map(({ project, health: own }) => (
        <Pressable
          key={project.id}
          role="link"
          accessibilityHint="Opens the project"
          onPress={() => router.push(`/projects/${project.id}` as never)}
          style={[styles.item, { borderTopColor: theme.border }]}>
          <ThemedText type="smallBold" numberOfLines={2}>
            {project.name}
          </ThemedText>
          <ProjectHealthLine health={own} />
        </Pressable>
      ))}
      {troubled.length > SHOWN ? (
        <Button
          label={`${troubled.length - SHOWN} more`}
          size="sm"
          variant="ghost"
          iconRight="chevronRight"
          role="link"
          accessibilityHint="Opens all projects"
          onPress={() => router.push('/projects' as never)}
        />
      ) : null}
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  item: {
    gap: 2,
    paddingTop: Spacing.three - 4,
    borderTopWidth: 1,
  },
});
