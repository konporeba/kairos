import { type ReactNode, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { weekdayName } from '@/components/review-time';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { asOfLabel, headline } from '@/lib/weekly-review';
import { retryWeekSummary } from '@/lib/weekly-review-api';
import type { WeekFigures, WeeklyReview } from '@/lib/weekly-reviews';

/** Pending an hour after the summary was made: the sweep would have written it by now. */
const STUCK_MS = 60 * 60 * 1000;
const stuck = (review: WeeklyReview, now: Date) =>
  review.summaryStatus === 'pending' && !!review.summarisedAt && now.getTime() - Date.parse(review.summarisedAt) > STUCK_MS;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The figures under the headline: only the lines that have data. */
function figureLines(f: WeekFigures): string[] {
  const lines = [`${plural(f.completed, 'task')} done`];
  const judged = f.planned.hit + f.planned.missed;
  if (judged > 0) lines.push(`Plan hit on ${f.planned.hit} of ${plural(judged, 'planned day')}`);
  if (f.postpones.count > 0) lines.push(`${plural(f.postpones.count, 'postpone')} · ${plural(f.postpones.days, 'day')} slipped`);
  if (f.promises.due > 0) lines.push(`${f.promises.kept} of ${plural(f.promises.due, 'promised date')} kept`);
  if (f.lateFollowUps > 0) lines.push(`${plural(f.lateFollowUps, 'follow-up')} late`);
  return lines;
}

/**
 * Step 1 of the weekly review (S-27): the headline and figures (live when online, else the
 * stored snapshot), and the AI summary labelled with when it was made. Without text: "Writing
 * summary…" while pending, or Retry once writing failed or has been pending for over an hour
 * (the function crashed or was refused). The figures always show.
 */
export function WeeklyReviewSummary({
  review,
  figures,
  live,
  soFar,
  loading,
  now,
}: {
  review: WeeklyReview | undefined;
  figures: WeekFigures | null;
  /** The figures were read just now (not the stored snapshot). */
  live: boolean;
  soFar: boolean;
  loading: boolean;
  now: Date;
}) {
  const theme = useTheme();
  const { settings, sync } = useTasks();
  const [retrying, setRetrying] = useState(false);
  const [retryProblem, setRetryProblem] = useState<string | null>(null);
  const asOf = review?.summarisedAt ? asOfLabel(review.summarisedAt, settings.timeZone) : null;

  async function retry() {
    if (!review || retrying) return;
    setRetrying(true);
    setRetryProblem(null);
    const ok = await retryWeekSummary(review.weekStart);
    setRetrying(false);
    if (ok) void sync();
    else setRetryProblem("Couldn't write it now. Retry needs a connection; the summary job also keeps trying.");
  }

  let text: ReactNode;
  if (review?.summaryText) {
    text = (
      <>
        <ThemedText>{review.summaryText}</ThemedText>
        {asOf ? (
          <ThemedText type="small" themeColor="textSecondary">
            Summary as of {asOf}
          </ThemedText>
        ) : null}
      </>
    );
  } else if (review?.summarisedAt && (review.summaryStatus === 'failed' || stuck(review, now))) {
    text = (
      <View style={styles.row}>
        <ThemedText type="small" themeColor="textSecondary">
          Summary text unavailable ·
        </ThemedText>
        <Pressable role="button" hitSlop={6} disabled={retrying} onPress={() => void retry()}>
          <ThemedText type="small" style={{ color: retrying ? theme.textSecondary : theme.accent }}>
            {retrying ? 'Writing…' : 'Retry'}
          </ThemedText>
        </Pressable>
      </View>
    );
  } else if (review?.summarisedAt) {
    text = (
      <ThemedText type="small" themeColor="textSecondary">
        Writing summary…
      </ThemedText>
    );
  } else {
    text = (
      <ThemedText type="small" themeColor="textSecondary">
        The summary is written {weekdayName(settings.reviewDay, true)} at {settings.reviewTime}.
      </ThemedText>
    );
  }

  return (
    <View style={styles.wrap}>
      {figures ? (
        <>
          <ThemedText type="smallBold">
            {headline(figures)}
            {soFar ? ' (so far)' : ''}
          </ThemedText>
          <View style={styles.lines}>
            {figureLines(figures).map((line) => (
              <ThemedText key={line} type="small" themeColor="textSecondary">
                {line}
              </ThemedText>
            ))}
          </View>
          {!live && asOf ? (
            <ThemedText type="small" themeColor="textSecondary">
              Showing the summary as of {asOf}
            </ThemedText>
          ) : null}
        </>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          {loading ? 'Loading the week…' : "This week's figures need a connection."}
        </ThemedText>
      )}
      <View style={[styles.text, { backgroundColor: theme.backgroundElement }]}>{text}</View>
      {retryProblem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {retryProblem}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  lines: {
    gap: Spacing.half,
  },
  text: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one,
  },
});
