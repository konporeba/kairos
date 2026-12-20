import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { type Deferral, deferFields, formatMinutes, type Overload } from '@/lib/overload';
import { quadrantOf } from '@/lib/priority';
import { localDay, type PendingTask } from '@/lib/tasks';

/**
 * The overload warning on Today (S-07, FR-023): today's tasks that don't fit and/or the first day
 * in the next 7 whose work due by then exceeds the free time, with the least important tasks to
 * defer and where to. Defer moves the due date as the owner's own change, so S-06 counts it as a
 * postponement (a task due later, or undated, only has its start moved; see deferFields); the
 * warning re-computes and goes away once everything fits. Nothing is rendered
 * when nothing is overloaded.
 */
export function OverloadBanner({ day, week }: Overload<PendingTask>) {
  const theme = useTheme();
  const { update } = useTasks();
  const [problem, setProblem] = useState<string | null>(null);
  if (!day && !week) return null;

  const now = new Date();
  const today = localDay(now);
  const seen = new Set<string>();
  const suggestions = [...(day?.suggestions ?? []), ...(week?.suggestions ?? [])].filter((s) => {
    if (seen.has(s.task.id)) return false;
    seen.add(s.task.id);
    return true;
  });

  async function defer({ task, to }: Deferral<PendingTask>) {
    try {
      await update(task.id, deferFields(task, to, today));
      setProblem(null);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.accent }]}>
      {/* Only the headline is announced; the suggestions change with every Defer. */}
      <View accessibilityRole="alert" style={styles.headline}>
        {day ? <ThemedText type="smallBold">Today is over by {formatMinutes(day.overMinutes)}</ThemedText> : null}
        {week ? (
          <ThemedText type="smallBold">
            Next 7 days: {formatMinutes(week.dueMinutes)} due by {dayLabel(week.day)}, {formatMinutes(week.freeMinutes)}{' '}
            free until then
          </ThemedText>
        ) : null}
      </View>
      {suggestions.length > 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          To make it fit, defer:
        </ThemedText>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Nothing to suggest: what&apos;s left is urgent and important, or set at a time.
        </ThemedText>
      )}
      {suggestions.map((s) => (
        <View key={s.task.id} style={styles.row}>
          <ThemedText type="small" style={styles.title} numberOfLines={2}>
            <ThemedText type="small" themeColor="textSecondary">
              Q{quadrantOf(s.task, now).quadrant}{' '}
            </ThemedText>
            {s.task.title}
          </ThemedText>
          <Pressable
            role="button"
            accessibilityLabel={`Defer "${s.task.title}" to ${dayLabel(s.to)}`}
            onPress={() => void defer(s)}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Defer to {dayLabel(s.to)}
            </ThemedText>
          </Pressable>
          {s.deleteHint ? (
            <Pressable
              role="button"
              accessibilityLabel={`Open "${s.task.title}" to delete it`}
              onPress={() => router.push({ pathname: '/task/[id]', params: { id: s.task.id } })}>
              <ThemedText type="small" style={{ color: theme.accent }}>
                or delete it?
              </ThemedText>
            </Pressable>
          ) : null}
        </View>
      ))}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  headline: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: Spacing.two,
  },
  title: {
    flexShrink: 1,
    flexGrow: 1,
    flexBasis: '50%',
  },
});
