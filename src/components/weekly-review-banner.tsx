import { router } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { reviewBanner, weekTitle } from '@/lib/weekly-review';

/**
 * "Weekly review ready · Week of 4 Jan" on Today (S-27): from the summary's moment until the
 * review is finished or the next summary replaces it. Skipping it changes nothing.
 */
export function WeeklyReviewBanner({ now }: { now: Date }) {
  const theme = useTheme();
  const { settings, weeklyReviews } = useTasks();
  const review = useMemo(() => reviewBanner(now, settings, weeklyReviews), [now, settings, weeklyReviews]);
  if (!review) return null;

  return (
    <Pressable
      role="link"
      accessibilityHint="Opens the weekly review: summary, wins, what slipped, and next week's plan"
      onPress={() => router.push('/weekly-review')}
      style={[styles.box, { borderColor: theme.accent }]}>
      <ThemedText type="smallBold">Weekly review ready</ThemedText>
      <ThemedText type="small" style={{ color: theme.accent }}>
        {weekTitle(review.weekStart)} · Review and plan next week ›
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.half,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
});
