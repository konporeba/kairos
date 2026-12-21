import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CopyReadyBy } from '@/components/copy-ready-by';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useForecast } from '@/hooks/use-forecast';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { Forecast } from '@/lib/forecast';
import { activePromise, canSetDue, promisedDay, type PromiseStatus, promiseStatus, rangeLabel } from '@/lib/ready-by';
import { localDay, type PendingTask } from '@/lib/tasks';

const CONFIDENCE = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' } as const;
const STATUS: Record<PromiseStatus, string> = { 'on-track': 'on track', tight: 'tight', 'at-risk': 'at risk', missed: 'missed' };

/** What the forecast says when it has no range to share. */
export function noRangeText(forecast: Exclude<Forecast, { kind: 'range' }>): string {
  if (forecast.kind === 'waiting') return `Waiting for ${forecast.name}, no forecast`;
  if (forecast.early === null) return 'More than 8 weeks of work away, too far to forecast';
  return `Earliest ${promisedDay(forecast.early)}, could take more than 8 weeks`;
}

/**
 * "Ready by" on the task screen (S-20, FR-025): when the saved task will be ready, how sure that
 * is and why, the copy buttons, and the date already promised with how it stands now.
 */
export function ReadyBy({ task, onDueSet }: { task: PendingTask; onDueSet: (date: string) => void }) {
  const theme = useTheme();
  const { readyByShares, settings, update, withdrawShare } = useTasks();
  const now = useNow();
  const forecast = useForecast(now)(task);
  const [error, setError] = useState<string | null>(null);
  // Null only for a completed or deleted task.
  if (!forecast) return null;

  const today = localDay(now);
  const promise = activePromise(task.id, readyByShares);
  const status = promise ? promiseStatus(promise, forecast, today, settings) : null;

  async function act(save: () => Promise<unknown>) {
    setError(null);
    try {
      await save();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  const link = (label: string, spoken: string, onPress: () => void) => (
    <Pressable role="button" hitSlop={8} accessibilityLabel={spoken} onPress={onPress}>
      <ThemedText type="smallBold" style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.section} role="region" accessibilityLabel="Ready by">
      <ThemedText type="smallBold">Ready by</ThemedText>
      {forecast.kind === 'range' ? (
        <>
          <ThemedText type="small">Ready {rangeLabel(forecast)}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {CONFIDENCE[forecast.confidence]} · {forecast.reason}
          </ThemedText>
          <CopyReadyBy task={task} range={forecast} onDueSet={onDueSet} />
        </>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          {noRangeText(forecast)}
        </ThemedText>
      )}
      {promise && status ? (
        <View style={styles.row}>
          <ThemedText type="small" style={status === 'at-risk' || status === 'missed' ? { color: theme.accent } : undefined}>
            Promised {promisedDay(promise.lateOn)} · {STATUS[status]}
          </ThemedText>
          {canSetDue(task, promise.lateOn, today)
            ? link(`Set due ${promisedDay(promise.lateOn)}`, `Set the due date to ${promisedDay(promise.lateOn)}`, () =>
                void act(async () => {
                  await update(task.id, { due_date: promise.lateOn });
                  onDueSet(promise.lateOn);
                }),
              )
            : null}
          {link('Not shared', `Not shared: drop the promise for ${promisedDay(promise.lateOn)}`, () => void act(() => withdrawShare(promise.id)))}
        </View>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.three,
    rowGap: Spacing.one,
  },
});
