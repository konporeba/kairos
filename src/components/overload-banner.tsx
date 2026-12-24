import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { NoticeCard } from '@/components/notice-card';
import { QuadrantBadge } from '@/components/pill';
import { ThemedText } from '@/components/themed-text';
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
    <NoticeCard
      icon="layers"
      tone="warning"
      // Only the headline is announced; the suggestions change with every Defer.
      title={
        <View accessibilityRole="alert" style={styles.headline}>
          {day ? <ThemedText type="smallBold">Today is over by {formatMinutes(day.overMinutes)}</ThemedText> : null}
          {week ? (
            <ThemedText type={day ? 'small' : 'smallBold'} themeColor={day ? 'textSecondary' : undefined}>
              Next 7 days: {formatMinutes(week.dueMinutes)} due by {dayLabel(week.day)}, {formatMinutes(week.freeMinutes)} free until then
            </ThemedText>
          ) : null}
        </View>
      }
      body={suggestions.length > 0 ? 'To make it fit, defer:' : "Nothing to suggest: what's left is urgent and important, or set at a time."}>
      {suggestions.map((s) => (
        <View key={s.task.id} style={[styles.row, { borderTopColor: theme.border }]}>
          <View style={styles.title}>
            <QuadrantBadge quadrant={quadrantOf(s.task, now).quadrant} />
            <ThemedText type="small" style={styles.flex} numberOfLines={2}>
              {s.task.title}
            </ThemedText>
          </View>
          <View style={styles.buttons}>
            <Button
              label={`Defer to ${dayLabel(s.to)}`}
              icon="redo"
              size="sm"
              variant="soft"
              accessibilityLabel={`Defer "${s.task.title}" to ${dayLabel(s.to)}`}
              onPress={() => void defer(s)}
            />
            {s.deleteHint ? (
              <Button
                label="or delete it?"
                size="sm"
                variant="ghost"
                accessibilityLabel={`Open "${s.task.title}" to delete it`}
                onPress={() => router.push({ pathname: '/task/[id]', params: { id: s.task.id } })}
              />
            ) : null}
          </View>
        </View>
      ))}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
    </NoticeCard>
  );
}

const styles = StyleSheet.create({
  headline: {
    gap: 2,
  },
  row: {
    gap: Spacing.two,
    paddingTop: Spacing.three - 4,
    borderTopWidth: 1,
  },
  title: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  flex: {
    flex: 1,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
