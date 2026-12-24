import { router } from 'expo-router';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { Project, ProjectHealth as Health } from '@/lib/projects';
import { webOnly } from '@/lib/web-style';

const LABEL = { 'on-track': 'On track', 'at-risk': 'At risk', stalled: 'Stalled' } as const;

/** The colour a health label is drawn in: on track reads as good, the other two need a look. */
export const HEALTH_TONE: Record<Health['label'], { fg: ThemeColor; soft: ThemeColor }> = {
  'on-track': { fg: 'success', soft: 'successSoft' },
  'at-risk': { fg: 'warning', soft: 'warningSoft' },
  stalled: { fg: 'warning', soft: 'warningSoft' },
};

/** "At risk · Finishes Wed 4 Feb, deadline Fri 30 Jan"; at risk and stalled stand out. */
export function ProjectHealthLine({ health }: { health: Health }) {
  return (
    <ThemedText type="small" themeColor="textSecondary">
      <ThemedText type="smallBold" themeColor={HEALTH_TONE[health.label].fg}>
        {LABEL[health.label]}
      </ThemedText>
      {` · ${health.reason}`}
    </ThemedText>
  );
}

/**
 * A project's name with its health and why; "Completed" when it has none. Opens the project.
 * Rows sit in a grouped card; the last one drops its divider.
 */
export function ProjectRow({ project, health, last = false }: { project: Project; health: Health | null; last?: boolean }) {
  const theme = useTheme();
  const tone = health ? HEALTH_TONE[health.label] : { fg: 'textSecondary' as const, soft: 'backgroundSelected' as const };
  return (
    <Pressable
      role="link"
      accessibilityHint="Opens the project"
      onPress={() => router.push(`/projects/${project.id}` as never)}
      style={(state) => [
        styles.row,
        { borderBottomColor: last ? 'transparent' : theme.border },
        webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease' }),
        (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
      ]}>
      <View style={[styles.icon, { backgroundColor: theme[tone.soft] }]}>
        <Icon name={health ? 'briefcase' : 'checkCircle'} size={16} color={tone.fg} />
      </View>
      <View style={styles.text}>
        <ThemedText numberOfLines={1}>{project.name}</ThemedText>
        {health ? (
          <ProjectHealthLine health={health} />
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            Completed
          </ThemedText>
        )}
      </View>
      <Icon name="chevronRight" size={16} color="textSecondary" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three,
    borderBottomWidth: 1,
  },
  icon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    gap: 2,
  },
});
