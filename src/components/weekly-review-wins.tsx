import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { Pill, QuadrantBadge } from '@/components/pill';
import { EmptyState } from '@/components/section-header';
import { TaskGroup } from '@/components/task-group';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { fetchWeekWins } from '@/lib/weekly-review-api';
import type { WeekFigures, WinFigure } from '@/lib/weekly-reviews';

/**
 * Step 2 of the weekly review (S-27): the projects finished, then the week's top 5 done tasks
 * (Q1, Q2, kept promises, then the rest), each with its quadrant as of the day it was done.
 * "and N more" reads the full list from the server, so it needs a connection.
 */
export function WeeklyReviewWins({ figures, live, asOf }: { figures: WeekFigures | null; live: boolean; asOf: string | null }) {
  const theme = useTheme();
  const [all, setAll] = useState<WinFigure[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!figures) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        The week&apos;s wins need a connection.
      </ThemedText>
    );
  }

  const shown = all ?? figures.wins;
  const more = figures.winsTotal - figures.wins.length;

  async function expand() {
    if (!figures || loading) return;
    setLoading(true);
    setProblem(null);
    const wins = await fetchWeekWins(figures.weekStart);
    setLoading(false);
    if (wins) setAll(wins);
    else setProblem('The full list needs a connection.');
  }

  return (
    <View style={styles.wrap}>
      {figures.projectsDone.length > 0 ? (
        <View style={[styles.projects, { backgroundColor: theme.accentSoft }]}>
          <Icon name="flag" size={18} color="accent" />
          <ThemedText type="smallBold" style={styles.grow}>
            Finished {figures.projectsDone.length === 1 ? 'a project' : `${figures.projectsDone.length} projects`}: {figures.projectsDone.map((p) => p.name).join(', ')}
          </ThemedText>
        </View>
      ) : null}
      {shown.length === 0 ? (
        <EmptyState icon="sprout" title="Nothing done this week" hint="A fresh start: next week's plan is two steps away." />
      ) : (
        <TaskGroup>
          {shown.map((win, i) => (
            <WinRow key={win.taskId} win={win} last={i === shown.length - 1} />
          ))}
        </TaskGroup>
      )}
      {more > 0 && all === null ? (
        <Button label={loading ? 'Loading…' : `Show ${more} more`} iconRight="chevronDown" size="sm" variant="ghost" disabled={loading} onPress={() => void expand()} style={{ alignSelf: 'flex-start' }} />
      ) : null}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
      {!live && asOf ? (
        <ThemedText type="small" themeColor="textSecondary">
          Showing the summary as of {asOf}
        </ThemedText>
      ) : null}
    </View>
  );
}

function WinRow({ win, last }: { win: WinFigure; last: boolean }) {
  const theme = useTheme();
  const { taskById } = useTasks();
  // Done tasks stay on the device for 7 days; an older one is shown but cannot be opened here.
  const onDevice = taskById.has(win.taskId);
  const body = (
    <>
      <View style={[styles.tick, { backgroundColor: theme.accent }]}>
        <Icon name="check" size={13} color="onAccent" />
      </View>
      <ThemedText style={styles.grow}>{win.title}</ThemedText>
      <View style={styles.chips}>
        {win.keptPromise ? <Pill label="Kept promise" icon="flag" tone="accent" /> : null}
        {win.quadrant <= 3 ? <QuadrantBadge quadrant={win.quadrant as 1 | 2 | 3} /> : null}
      </View>
    </>
  );
  return onDevice ? (
    <Pressable
      role="link"
      style={[styles.win, { borderBottomColor: last ? 'transparent' : theme.border }]}
      onPress={() => router.push({ pathname: '/task/[id]', params: { id: win.taskId } })}>
      {body}
    </Pressable>
  ) : (
    <View style={[styles.win, { borderBottomColor: last ? 'transparent' : theme.border }]}>{body}</View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  win: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.three,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
  },
  tick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grow: {
    flex: 1,
  },
  projects: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: 18,
  },
  chips: {
    flexDirection: 'row',
    gap: Spacing.one,
  },
});
