import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { NoticeCard } from '@/components/notice-card';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useJobHealth } from '@/hooks/use-job-health';
import { useTheme } from '@/hooks/use-theme';
import { jobWarning } from '@/lib/job-health';

/**
 * Today's warning for scheduled jobs that failed or are overdue, or whose run log the server
 * refused to give (a broken check must not look like "all ok"). One line when a single job
 * needs a look; several fold into a count that opens to the list. Renders nothing while
 * loading, when every job is ok, or when offline (that says nothing about the jobs).
 */
export function JobWarning() {
  const state = useJobHealth();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  if (state.status === 'loading') return null;
  if (state.status === 'error' && state.problem === 'offline') return null;

  const lines =
    state.status === 'error'
      ? ["Couldn't check scheduled jobs"]
      : state.jobs
          .map(({ job, health }) => jobWarning(job, health))
          .filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  const failed = lines.some((l) => /failed|never run|couldn't/i.test(l));
  const single = lines.length === 1;

  return (
    <NoticeCard
      role="alert"
      icon="alert"
      tone={failed ? 'danger' : 'warning'}
      title={single ? lines[0] : `${lines.length} background jobs need a look`}
      body={single ? 'Kairos keeps your tasks safe; this only affects automation.' : undefined}
      right={
        single ? undefined : (
          <Button
            label={open ? 'Hide' : 'Show'}
            size="sm"
            variant="ghost"
            iconRight={open ? 'chevronUp' : 'chevronDown'}
            accessibilityLabel={open ? 'Hide the job list' : 'Show the job list'}
            onPress={() => setOpen((o) => !o)}
          />
        )
      }>
      {open && !single ? (
        <View style={styles.lines}>
          {lines.map((line) => (
            <View key={line} style={styles.line}>
              <View style={styles.bullet}>
                <Icon name="dot" size={10} filled color={failed ? theme.danger : theme.warning} />
              </View>
              <ThemedText type="small" style={styles.flex}>
                {line}
              </ThemedText>
            </View>
          ))}
        </View>
      ) : null}
      <Button label="See scheduled jobs" size="sm" variant="secondary" iconRight="arrowRight" role="link" onPress={() => router.push('/account')} />
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  lines: {
    gap: Spacing.one + 2,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  bullet: {
    paddingTop: 5,
  },
  flex: {
    flex: 1,
  },
});
