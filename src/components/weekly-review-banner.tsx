import { router } from 'expo-router';
import { useMemo } from 'react';

import { NoticeCard } from '@/components/notice-card';
import { useTasks } from '@/hooks/use-tasks';
import { reviewBanner, weekTitle } from '@/lib/weekly-review';

/**
 * "Weekly review ready · Week of 4 Jan" on Today (S-27): from the summary's moment until the
 * review is finished or the next summary replaces it. Skipping it changes nothing.
 */
export function WeeklyReviewBanner({ now }: { now: Date }) {
  const { settings, weeklyReviews } = useTasks();
  const review = useMemo(() => reviewBanner(now, settings, weeklyReviews), [now, settings, weeklyReviews]);
  if (!review) return null;

  return (
    <NoticeCard
      icon="undo"
      tone="q2"
      title="Weekly review ready"
      body={`${weekTitle(review.weekStart)} · Review and plan next week`}
      accessibilityHint="Opens the weekly review: summary, wins, what slipped, and next week's plan"
      onPress={() => router.push('/weekly-review')}
    />
  );
}
