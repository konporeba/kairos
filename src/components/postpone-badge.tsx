import { Pill } from '@/components/pill';
import type { PostponeStats } from '@/lib/postponements';

/**
 * "↻3 · 5d": postponed 3 times, 5 days slipped in all (FR-028). Chronic tasks (3 or more) stand
 * out in rose. Nothing for a task never postponed.
 */
export function PostponeBadge({ stats }: { stats: PostponeStats | undefined }) {
  if (!stats || stats.count === 0) return null;
  const label = `Postponed ${stats.count} ${stats.count === 1 ? 'time' : 'times'}, ${stats.days} ${stats.days === 1 ? 'day' : 'days'}${stats.chronic ? ' — chronic' : ''}`;
  return <Pill label={`${stats.count}× · ${stats.days}d`} icon="redo" tone={stats.chronic ? 'danger' : 'warning'} accessibilityLabel={label} />;
}
