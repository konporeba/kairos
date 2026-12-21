import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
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
        <ThemedText type="smallBold">Finished: {figures.projectsDone.map((p) => p.name).join(', ')}</ThemedText>
      ) : null}
      {shown.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Nothing done this week.
        </ThemedText>
      ) : (
        shown.map((win) => <WinRow key={win.taskId} win={win} />)
      )}
      {more > 0 && all === null ? (
        <Pressable role="button" hitSlop={6} disabled={loading} onPress={() => void expand()}>
          <ThemedText type="small" style={{ color: loading ? theme.textSecondary : theme.accent }}>
            {loading ? 'Loading…' : `and ${more} more`}
          </ThemedText>
        </Pressable>
      ) : null}
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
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

function WinRow({ win }: { win: WinFigure }) {
  const theme = useTheme();
  const { taskById } = useTasks();
  // Done tasks stay on the device for 7 days; an older one is shown but cannot be opened here.
  const onDevice = taskById.has(win.taskId);
  const body = (
    <>
      <ThemedText type="small">✓ {win.title}</ThemedText>
      <View style={styles.chips}>
        {win.quadrant <= 3 ? (
          <ThemedText type="small" style={[styles.chip, { backgroundColor: theme.backgroundSelected }]}>
            Q{win.quadrant}
          </ThemedText>
        ) : null}
        {win.keptPromise ? (
          <ThemedText type="small" style={[styles.chip, { backgroundColor: theme.backgroundSelected }]}>
            kept promise
          </ThemedText>
        ) : null}
      </View>
    </>
  );
  return onDevice ? (
    <Pressable
      role="link"
      style={[styles.win, { borderBottomColor: theme.backgroundSelected }]}
      onPress={() => router.push({ pathname: '/task/[id]', params: { id: win.taskId } })}>
      {body}
    </Pressable>
  ) : (
    <View style={[styles.win, { borderBottomColor: theme.backgroundSelected }]}>{body}</View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  win: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chips: {
    flexDirection: 'row',
    gap: Spacing.one,
  },
  chip: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderRadius: 999,
    overflow: 'hidden',
  },
});
