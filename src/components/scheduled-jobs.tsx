import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useJobHealth } from '@/hooks/use-job-health';
import { useTheme } from '@/hooks/use-theme';
import type { JobHealth } from '@/lib/job-health';

const lastRunLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function stateText(health: JobHealth): string {
  if (health.state === 'ok') return 'OK';
  if (health.state === 'failed') return health.detail ? `Failed: ${health.detail}` : 'Failed';
  return 'Overdue';
}

/** Account's list of registered scheduled jobs with their state and last successful run. */
export function ScheduledJobs() {
  const state = useJobHealth();
  const theme = useTheme();

  return (
    <ThemedView style={styles.section}>
      <ThemedText type="smallBold">Scheduled jobs</ThemedText>
      {state.status === 'loading' ? (
        <ThemedText type="small" themeColor="textSecondary">
          Checking…
        </ThemedText>
      ) : state.status === 'error' ? (
        <ThemedText type="small" themeColor="textSecondary">
          Couldn&apos;t check scheduled jobs. Kairos tries again when you reopen it.
        </ThemedText>
      ) : (
        state.jobs.map(({ job, health }) => (
          <ThemedView key={job.name} type="backgroundElement" style={styles.row}>
            <ThemedView type="backgroundElement" style={styles.rowTop}>
              <ThemedText type="small">{job.label}</ThemedText>
              <ThemedText
                type="smallBold"
                style={health.state === 'ok' ? undefined : { color: theme.accent }}>
                {stateText(health)}
              </ThemedText>
            </ThemedView>
            <ThemedText type="small" themeColor="textSecondary">
              Last successful run: {health.lastOkAt ? lastRunLabel.format(health.lastOkAt) : 'never'}
            </ThemedText>
          </ThemedView>
        ))
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  row: {
    gap: Spacing.half,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  rowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
});
