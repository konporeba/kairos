import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CopyReadyBy } from '@/components/copy-ready-by';
import { noRangeText } from '@/components/ready-by';
import { NoticeCard } from '@/components/notice-card';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useForecast } from '@/hooks/use-forecast';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { DayPlanResult } from '@/lib/day-plan';
import { promisedDay, promisesInTrouble, rangeLabel } from '@/lib/ready-by';
import { localDay, type PendingTask } from '@/lib/tasks';

/** "1 promised date missed", "2 promised dates at risk", "3 promised dates: 1 missed, 2 at risk". */
function headline(missed: number, atRisk: number): string {
  const total = missed + atRisk;
  const dates = `${total} promised ${total === 1 ? 'date' : 'dates'}`;
  if (missed === 0) return `${dates} at risk`;
  if (atRisk === 0) return `${dates} missed`;
  return `${dates}: ${missed} missed, ${atRisk} at risk`;
}

/**
 * Promised dates in trouble, on Today (S-20, FR-025): shared ready-by dates that even the good
 * case now misses, or that have passed, while the client can still be told. Copying the new date
 * makes it the promise, so the task leaves the card. Nothing is rendered when all is well.
 */
export function PromiseCard({ now, plan }: { now: Date; plan: DayPlanResult<PendingTask> }) {
  const theme = useTheme();
  const { tasks, readyByShares, settings } = useTasks();
  const forecast = useForecast(now, plan);
  const today = localDay(now);
  const troubled = useMemo(
    () => promisesInTrouble(tasks, readyByShares, forecast, today, settings),
    [tasks, readyByShares, forecast, today, settings],
  );
  if (troubled.length === 0) return null;
  const missed = troubled.filter((p) => p.status === 'missed').length;

  return (
    <NoticeCard
      icon="flag"
      tone={missed > 0 ? 'danger' : 'warning'}
      // Only the headline is announced; the dates below may change every minute.
      title={
        <View accessibilityRole="alert">
          <ThemedText type="smallBold">{headline(missed, troubled.length - missed)}</ThemedText>
        </View>
      }
      body="Copy the new date to update the client.">
      {troubled.map(({ task, promise, status, forecast: next }) => (
        <View key={task.id} style={[styles.item, { borderTopColor: theme.border }]}>
          <Pressable
            role="link"
            accessibilityHint="Opens the task"
            onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })}>
            <ThemedText type="smallBold" numberOfLines={2}>
              {task.title}
            </ThemedText>
            <ThemedText type="caption" themeColor="textSecondary">
              Promised {promisedDay(promise.lateOn)}
              {status === 'missed' ? ' has passed' : ''} · {next.kind === 'range' ? `now ${rangeLabel(next)}` : noRangeText(next)}
            </ThemedText>
          </Pressable>
          {next.kind === 'range' ? <CopyReadyBy task={task} range={next} again /> : null}
        </View>
      ))}
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  item: {
    gap: Spacing.two,
    paddingTop: Spacing.three - 4,
    borderTopWidth: 1,
  },
});
