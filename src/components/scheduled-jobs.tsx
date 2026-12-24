import { StyleSheet, View } from 'react-native';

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
    <ThemedView style={[styles.section, { backgroundColor: theme.backgroundElement }]}>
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
        state.jobs.map(({ job, health }, i) => {
          const tone = health.state === 'ok' ? theme.success : health.state === 'failed' ? theme.danger : theme.warning;
          return (
            <View key={job.name} style={[styles.row, i > 0 ? { borderTopColor: theme.border, borderTopWidth: 1 } : null]}>
              <View style={styles.rowTop}>
                <View style={[styles.dot, { backgroundColor: tone }]} />
                <ThemedText type="small" style={styles.flex}>
                  {job.label}
                </ThemedText>
                {health.state === 'ok' ? (
                  <ThemedText type="mono" style={{ color: tone }}>
                    OK
                  </ThemedText>
                ) : null}
              </View>
              {health.state === 'ok' ? null : (
                <ThemedText type="caption" style={[styles.indent, { color: tone }]}>
                  {stateText(health)}
                </ThemedText>
              )}
              <ThemedText type="caption" themeColor="textTertiary" style={styles.indent}>
                Last successful run: {health.lastOkAt ? lastRunLabel.format(health.lastOkAt) : 'never'}
              </ThemedText>
            </View>
          );
        })
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
    padding: Spacing.three,
  },
  row: {
    gap: 2,
    paddingVertical: Spacing.two + 2,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  flex: {
    flex: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  indent: {
    paddingLeft: 16,
  },
});
