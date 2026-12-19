import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import type { PostponeStats } from '@/lib/postponements';

/**
 * "↻3 · 5d": postponed 3 times, 5 days slipped in all (FR-028). Chronic tasks (3 or more) in the
 * accent colour. Nothing for a task never postponed.
 */
export function PostponeBadge({ stats }: { stats: PostponeStats | undefined }) {
  const theme = useTheme();
  if (!stats || stats.count === 0) return null;
  const label = `Postponed ${stats.count} ${stats.count === 1 ? 'time' : 'times'}, ${stats.days} ${stats.days === 1 ? 'day' : 'days'}${stats.chronic ? ' — chronic' : ''}`;
  return (
    <ThemedText
      type={stats.chronic ? 'smallBold' : 'small'}
      themeColor={stats.chronic ? undefined : 'textSecondary'}
      style={stats.chronic ? { color: theme.accent } : undefined}
      accessibilityLabel={label}>
      ↻{stats.count} · {stats.days}d
    </ThemedText>
  );
}
