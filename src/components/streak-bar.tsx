import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { progressLabel, type StreakNow } from '@/lib/streak';

/**
 * The plan streak on Today (S-22, FR-031): "🔥 12 · ❄ 2 · Q1 2/3 · 6/8 planned". The streak
 * and freezes come from the closed days; the rest is today against its approved plan, in the
 * accent colour while a Q1 task is still open. Tapping opens the history and days off.
 */
export function StreakBar({ streak, open, onToggle }: { streak: StreakNow; open: boolean; onToggle: () => void }) {
  const theme = useTheme();
  const today =
    streak.today === 'off'
      ? 'Day off'
      : streak.today === 'rest'
        ? 'Rest day'
        : streak.today === 'unapproved'
          ? 'Approve your plan to count today'
          : streak.today === 'hit'
            ? `✓ ${progressLabel(streak.progress)}`
            : progressLabel(streak.progress);
  return (
    <Pressable
      role="button"
      accessibilityLabel={`Plan streak ${streak.streak} days, ${streak.freezes} freezes left. Today: ${today}`}
      accessibilityHint={open ? 'Hides the streak history' : 'Shows the last 14 days and days off'}
      onPress={onToggle}
      style={styles.row}>
      <ThemedText type="small" themeColor="textSecondary">
        🔥 {streak.streak} · ❄ {streak.freezes} ·{' '}
      </ThemedText>
      <ThemedText
        type="small"
        themeColor={streak.today === 'at-risk' ? undefined : 'textSecondary'}
        style={streak.today === 'at-risk' ? { color: theme.danger } : undefined}>
        {today}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingVertical: Spacing.half,
  },
});
