import { Link } from 'expo-router';
import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useJobHealth } from '@/hooks/use-job-health';
import { useTheme } from '@/hooks/use-theme';
import { jobWarning } from '@/lib/job-health';

/**
 * Today's warning for scheduled jobs that failed or are overdue, or whose run log the server
 * refused to give (a broken check must not look like "all ok"). Renders nothing while loading,
 * when every job is ok, or when offline (that says nothing about the jobs).
 */
export function JobWarning() {
  const state = useJobHealth();
  const theme = useTheme();
  if (state.status === 'loading') return null;
  if (state.status === 'error' && state.problem === 'offline') return null;

  const lines =
    state.status === 'error'
      ? ["Couldn't check scheduled jobs"]
      : state.jobs
          .map(({ job, health }) => jobWarning(job, health))
          .filter((line): line is string => line !== null);
  if (lines.length === 0) return null;

  return (
    <ThemedView
      type="backgroundElement"
      accessibilityRole="alert"
      style={[styles.card, { borderColor: theme.accent }]}>
      {lines.map((line) => (
        <ThemedText key={line} type="smallBold">
          {line}
        </ThemedText>
      ))}
      <Link href="/account">
        <ThemedText type="small" style={{ color: theme.accent }}>
          See scheduled jobs
        </ThemedText>
      </Link>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
});
