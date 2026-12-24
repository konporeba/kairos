import { type ReactNode, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { weekdayName } from '@/components/review-time';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { Spacing, type ThemeColor } from '@/constants/theme';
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

type Tile = { icon: IconName; value: string; label: string; tone: ThemeColor; soft: ThemeColor };

/** The figures under the headline as tiles: only the ones that have data. */
function figureTiles(f: WeekFigures): Tile[] {
  const tiles: Tile[] = [{ icon: 'checkCircle', value: String(f.completed), label: f.completed === 1 ? 'task done' : 'tasks done', tone: 'accent', soft: 'accentSoft' }];
  const judged = f.planned.hit + f.planned.missed;
  if (judged > 0) tiles.push({ icon: 'target', value: `${f.planned.hit}/${judged}`, label: `planned ${judged === 1 ? 'day' : 'days'} hit`, tone: 'q2', soft: 'q2Soft' });
  if (f.postpones.count > 0)
    tiles.push({ icon: 'redo', value: String(f.postpones.count), label: `${f.postpones.count === 1 ? 'postpone' : 'postpones'} · ${plural(f.postpones.days, 'day')} slipped`, tone: 'warning', soft: 'warningSoft' });
  if (f.promises.due > 0) tiles.push({ icon: 'flag', value: `${f.promises.kept}/${f.promises.due}`, label: `promised ${f.promises.due === 1 ? 'date' : 'dates'} kept`, tone: 'q3', soft: 'q3Soft' });
  if (f.lateFollowUps > 0) tiles.push({ icon: 'hourglass', value: String(f.lateFollowUps), label: `late ${f.lateFollowUps === 1 ? 'follow-up' : 'follow-ups'}`, tone: 'danger', soft: 'dangerSoft' });
  return tiles;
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
        <Button label={retrying ? 'Writing…' : 'Retry'} icon="redo" size="sm" variant="ghost" disabled={retrying} onPress={() => void retry()} />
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
          <ThemedText type="headline">
            {headline(figures)}
            {soFar ? ' (so far)' : ''}
          </ThemedText>
          <View style={styles.tiles}>
            {figureTiles(figures).map((t) => (
              <View key={t.label} style={[styles.tile, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
                <View style={[styles.tileIcon, { backgroundColor: theme[t.soft] }]}>
                  <Icon name={t.icon} size={18} color={t.tone} />
                </View>
                <View style={styles.tileText}>
                  <ThemedText type="headline">{t.value}</ThemedText>
                  <ThemedText type="caption" themeColor="textSecondary">
                    {t.label}
                  </ThemedText>
                </View>
              </View>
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
      <View style={[styles.text, { backgroundColor: theme.accentSoft }]}>
        <View style={styles.aiHead}>
          <Icon name="sparkles" size={14} color="accent" />
          <ThemedText type="kicker" themeColor="accent">
            The week in a line
          </ThemedText>
        </View>
        {text}
      </View>
      {retryProblem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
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
  tiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  tile: {
    flexGrow: 1,
    flexBasis: 150,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: 18,
    borderWidth: 1,
  },
  tileIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: {
    flex: 1,
  },
  aiHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  text: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: 18,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one,
  },
});
