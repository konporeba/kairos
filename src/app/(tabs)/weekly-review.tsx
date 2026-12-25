import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { WeekPlanView } from '@/components/week-plan-view';
import { WeeklyReviewSlipped } from '@/components/weekly-review-slipped';
import { WeeklyReviewSummary } from '@/components/weekly-review-summary';
import { WeeklyReviewWins } from '@/components/weekly-review-wins';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Button } from '@/components/button';
import { Pill } from '@/components/pill';
import { Backdrop } from '@/components/backdrop';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useWeekPlan } from '@/hooks/use-week-plan';
import { needsWeekApproval } from '@/lib/week-plan';
import { asOfLabel, dayIn, mondayOf, reviewWeek, weekTitle } from '@/lib/weekly-review';
import { cachedWeekReview, fetchWeekReview } from '@/lib/weekly-review-api';
import type { WeekFigures, WeeklyReview } from '@/lib/weekly-reviews';

const STEPS = ['Summary', 'Wins', 'Slipped', 'Next week'] as const;

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** A `?week=` that names a Monday, else null. */
function weekParam(value: string | string[] | undefined): string | null {
  const week = Array.isArray(value) ? value[0] : value;
  return week && /^\d{4}-\d{2}-\d{2}$/.test(week) && mondayOf(week) === week ? week : null;
}

/** The first sentence of a summary, for the past weeks list. */
function firstSentence(text: string): string {
  return text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
}

/**
 * The weekly review (S-27, FR-033): Summary → Wins → Slipped → Next week, ending in approving
 * next week's plan, which marks the review finished. It shows the week of the latest summary
 * moment that has passed (this week "so far" before the first summary). `?week=` opens a past
 * week, read-only (no plan step). Skipping it is safe: nothing changes by itself.
 */
export default function WeeklyReviewScreen() {
  const theme = useTheme();
  const now = useNow();
  const { loaded, settings, weeklyReviews, saveWeeklyReview } = useTasks();
  const params = useLocalSearchParams<{ week?: string }>();
  const current = useMemo(() => reviewWeek(now, settings, weeklyReviews), [now, settings, weeklyReviews]);
  const asked = weekParam(params.week);
  const weekStart = asked ?? current.weekStart;
  const past = asked !== null && asked !== current.weekStart;
  const soFar = past ? false : current.soFar;
  const review: WeeklyReview | undefined = weeklyReviews.find((r) => r.weekStart === weekStart);
  const steps = past ? STEPS.slice(0, 3) : STEPS;
  const [step, setStep] = useState(0);
  const today = dayIn(now, settings.timeZone);

  // Live figures when online; the stored snapshot otherwise. Keyed by week and day, so a fetch
  // answers only the week it was asked for.
  const key = `${weekStart}|${today}`;
  const [read, setRead] = useState<{ key: string; figures: WeekFigures | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchWeekReview(weekStart, { today }).then((figures) => {
      if (alive) setRead({ key: `${weekStart}|${today}`, figures });
    });
    return () => {
      alive = false;
    };
  }, [weekStart, today]);
  const loading = read?.key !== key;
  const live = loading ? cachedWeekReview(weekStart, today) : read.figures;
  const figures = live ?? review?.figures ?? null;
  const asOf = review?.summarisedAt ? asOfLabel(review.summarisedAt, settings.timeZone) : null;

  // Opening the review is recorded once per week (the first write wins on every device).
  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || past || openedFor.current === weekStart) return;
    openedFor.current = weekStart;
    if (review?.openedAt) return;
    // Not stored on this device: try again the next time the screen settles on this week.
    saveWeeklyReview(weekStart, { opened_at: new Date().toISOString() }).catch(() => {
      openedFor.current = null;
    });
  }, [loaded, past, weekStart, review?.openedAt, saveWeeklyReview]);

  // Finished only from the last step: approving the week there, or Finish review.
  const [finishedHere, setFinishedHere] = useState<string | null>(null);
  const [finishProblem, setFinishProblem] = useState<string | null>(null);
  const finished = !!review?.finishedAt || finishedHere === weekStart;
  const finish = () => {
    if (finished) return;
    setFinishedHere(weekStart);
    setFinishProblem(null);
    saveWeeklyReview(weekStart, { finished_at: new Date().toISOString() }).catch(() => {
      setFinishedHere(null);
      setFinishProblem("Couldn't save on this device. Try again.");
    });
  };

  const earlier = useMemo(
    () =>
      weeklyReviews
        .filter((r) => r.summarisedAt !== null && r.weekStart !== weekStart && r.weekStart < current.weekStart)
        .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1)),
    [weeklyReviews, weekStart, current.weekStart],
  );

  const shown = Math.min(step, steps.length - 1);
  const go = (n: number) => setStep(Math.max(0, Math.min(steps.length - 1, n)));

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <BackButton label="Back" onPress={goBack} />
        <View style={styles.header}>
          <ScreenTitle kicker="Weekly review" title="Look back, plan ahead." marked="plan ahead." />
          <ThemedText type="small" themeColor="textSecondary">
            {weekTitle(weekStart)}
            {soFar ? ' · so far' : ''}
            {finished ? ' · ✓ reviewed' : past ? ' · not reviewed' : ''}
          </ThemedText>
          <View role="radiogroup" aria-label="Review steps" style={styles.steps}>
            {steps.map((name, i) => (
              <Pressable
                key={name}
                role="radio"
                aria-checked={i === shown}
                accessibilityLabel={`Step ${i + 1} of ${steps.length}: ${name}`}
                onPress={() => go(i)}
                style={styles.step}>
                <View style={[styles.stepBar, { backgroundColor: i <= shown ? theme.accent : theme.backgroundSelected }]} />
                <View style={styles.stepLabel}>
                  <ThemedText type="mono" themeColor={i === shown ? 'accent' : 'textSecondary'}>
                    {String(i + 1).padStart(2, '0')}
                  </ThemedText>
                  <ThemedText type={i === shown ? 'smallBold' : 'small'} themeColor={i === shown ? 'text' : 'textSecondary'} numberOfLines={1}>
                    {name}
                  </ThemedText>
                </View>
              </Pressable>
            ))}
          </View>
        </View>
        <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">

          {!loaded ? (
            <ThemedText type="small" themeColor="textSecondary">
              Loading…
            </ThemedText>
          ) : shown === 0 ? (
            <WeeklyReviewSummary review={review} figures={figures} live={live !== null} soFar={soFar} loading={loading} now={now} />
          ) : shown === 1 ? (
            <WeeklyReviewWins figures={figures} live={live !== null} asOf={asOf} />
          ) : shown === 2 ? (
            <WeeklyReviewSlipped weekStart={weekStart} now={now} followUps={!past} />
          ) : (
            <NextWeekStep now={now} finished={finished} problem={finishProblem} onFinish={finish} />
          )}

          <View style={styles.nav}>
            {shown > 0 ? (
              <BackButton label="Back" onPress={() => go(shown - 1)} />
            ) : (
              <View />
            )}
            {shown < steps.length - 1 ? (
              <Button label={`Next: ${steps[shown + 1]}`} iconRight="arrowRight" variant="primary" onPress={() => go(shown + 1)} />
            ) : null}
          </View>

          {earlier.length > 0 ? (
            <View style={styles.past}>
              <ThemedText type="smallBold">Past weeks</ThemedText>
              {earlier.map((r) => (
                <Pressable
                  key={r.id}
                  role="link"
                  onPress={() => router.push({ pathname: '/weekly-review', params: { week: r.weekStart } })}
                  style={[styles.pastRow, { borderBottomColor: theme.backgroundSelected }]}>
                  <View style={styles.pastHead}>
                    <ThemedText type="small">{weekTitle(r.weekStart)}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {r.finishedAt ? '✓' : 'not reviewed'}
                    </ThemedText>
                  </View>
                  {r.summaryText ? (
                    <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                      {firstSentence(r.summaryText)}
                    </ThemedText>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ) : null}
        </ScrollView>
        <UndoToast />
      </SafeAreaView>
    </ThemedView>
  );
}

/**
 * Step 4: the week plan, whose approval finishes the review; Finish review when next week needs
 * no approval. Its own component, so the plan is built only while this step is shown.
 */
function NextWeekStep({ now, finished, problem, onFinish }: { now: Date; finished: boolean; problem: string | null; onFinish: () => void }) {
  const theme = useTheme();
  const { weekPlan } = useTasks();
  const approvalNeeded = needsWeekApproval(useWeekPlan(now), weekPlan);
  return (
    <View style={styles.plan}>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
      {finished ? (
        <Pill label="Review done" icon="checkCircle" tone="accent" mono={false} style={styles.done} />
      ) : !approvalNeeded ? (
        <View style={styles.finishRow}>
          <Button label="Finish review" icon="check" variant="primary" onPress={onFinish} />
          <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
            Next week is already planned.
          </ThemedText>
        </View>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Approve the plan to finish the review.
        </ThemedText>
      )}
      <WeekPlanView now={now} onApproved={onFinish} />
    </View>
  );
}

const styles = StyleSheet.create({
  steps: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  step: {
    flex: 1,
    gap: Spacing.two,
    paddingVertical: Spacing.one,
  },
  stepBar: {
    height: 4,
    borderRadius: 2,
  },
  stepLabel: {
    gap: 2,
  },
  done: {
    alignSelf: 'flex-start',
  },
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  header: {
    gap: Spacing.two,
  },
  flex: {
    flex: 1,
  },
  content: {
    gap: Spacing.three,
    paddingBottom: Spacing.four,
  },
  plan: {
    gap: Spacing.two,
  },
  finishRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  finish: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  nav: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: Spacing.two,
  },
  past: {
    gap: Spacing.one,
    paddingTop: Spacing.four,
  },
  pastRow: {
    gap: Spacing.half,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pastHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
});
