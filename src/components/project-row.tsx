import { router } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { Project, ProjectHealth as Health } from '@/lib/projects';

const LABEL = { 'on-track': 'On track', 'at-risk': 'At risk', stalled: 'Stalled' } as const;

/** "At risk · Finishes Wed 4 Feb, deadline Fri 30 Jan"; at risk and stalled stand out. */
export function ProjectHealthLine({ health }: { health: Health }) {
  const theme = useTheme();
  const trouble = health.label !== 'on-track';
  return (
    <ThemedText type="small" themeColor="textSecondary">
      <ThemedText type="smallBold" style={trouble ? { color: theme.accent } : undefined}>
        {LABEL[health.label]}
      </ThemedText>
      {` · ${health.reason}`}
    </ThemedText>
  );
}

/** A project's name with its health and why; "Completed" when it has none. Opens the project. */
export function ProjectRow({ project, health }: { project: Project; health: Health | null }) {
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      accessibilityHint="Opens the project"
      onPress={() => router.push(`/projects/${project.id}` as never)}
      style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <ThemedText>{project.name}</ThemedText>
      {health ? (
        <ProjectHealthLine health={health} />
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Completed
        </ThemedText>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: Spacing.half,
    paddingVertical: Spacing.two + Spacing.one,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
