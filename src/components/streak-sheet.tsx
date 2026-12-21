import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { newestFirst } from '@/lib/plan-days';
import { addDays, daysBetween, moveToDate } from '@/lib/postponements';
import { HITS_PER_FREEZE, MAX_FREEZES, outcomeLabel, progressLabel, type StreakNow } from '@/lib/streak';
import { localDay } from '@/lib/tasks';

/** Most days one "Days off…" range may cover. */
const MAX_RANGE_DAYS = 60;

/**
 * The streak's history and days off (S-22): the last 14 closed days and today's live row; a
 * switch for today as a day off; and "Days off…" for a range from tomorrow on (vacation), with the
 * upcoming days off listed and removable. A day off neither breaks nor extends the streak; days
 * before today can't be changed (the server ignores them).
 */
export function StreakSheet({ streak, now }: { streak: StreakNow & { dayOff: boolean }; now: Date }) {
  const theme = useTheme();
  const { planDays, dayPlans, saveDayPlan } = useTasks();
  const today = localDay(now);
  const history = useMemo(() => newestFirst(planDays).slice(0, 14), [planDays]);
  const upcoming = useMemo(
    () => dayPlans.filter((p) => p.dayOff && p.planDate > today).sort((a, b) => (a.planDate < b.planDate ? -1 : 1)),
    [dayPlans, today],
  );
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  async function addRange() {
    const start = moveToDate(from, now, today);
    if ('problem' in start) return setProblem(start.problem);
    const end = to.trim() ? moveToDate(to, now, today) : { date: start.date };
    if ('problem' in end) return setProblem(end.problem);
    if (end.date < start.date) return setProblem('The last day off is before the first.');
    if (daysBetween(start.date, end.date) >= MAX_RANGE_DAYS) return setProblem(`Pick at most ${MAX_RANGE_DAYS} days.`);
    try {
      for (let d = start.date; d <= end.date; d = addDays(d, 1)) await saveDayPlan(d, { day_off: true });
      setFrom('');
      setTo('');
      setProblem(null);
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    }
  }

  const link = (label: string, onPress: () => void, hint?: string) => (
    <Pressable role="button" accessibilityHint={hint} onPress={onPress} hitSlop={6}>
      <ThemedText type="small" style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </Pressable>
  );

  return (
    <ThemedView type="backgroundElement" style={styles.box}>
      <ThemedText type="smallBold">Plan streak</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        A day hits the plan when every Q1 task and at least 80% of what you approved is done. A missed work
        day uses a freeze; you earn one back every {HITS_PER_FREEZE} hit days (max {MAX_FREEZES}).
      </ThemedText>

      <View style={styles.list}>
        <ThemedText type="small">
          Today · {streak.dayOff ? 'Day off' : streak.today === 'rest' ? 'Rest day' : progressLabel(streak.progress)}
        </ThemedText>
        {history.map((d) => (
          <ThemedText key={d.id} type="small" themeColor={d.outcome === 'miss' ? undefined : 'textSecondary'}>
            {dayLabel(d.day)} · {outcomeLabel(d.outcome)}
            {d.outcome === 'rest' || d.outcome === 'off' ? '' : ` · ${progressLabel(d)}`}
          </ThemedText>
        ))}
        {history.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">
            No closed days yet: each day is closed just after midnight.
          </ThemedText>
        ) : null}
      </View>

      <View style={styles.row}>
        <ThemedText type="small">Day off today: {streak.dayOff ? 'yes' : 'no'}</ThemedText>
        {link(
          streak.dayOff ? 'Count today' : 'Take today off',
          () => void saveDayPlan(today, { day_off: !streak.dayOff }),
          'A day off neither breaks nor extends the streak',
        )}
      </View>

      <ThemedText type="small">Days off…</ThemedText>
      <View style={styles.row}>
        <ThemedTextInput value={from} onChangeText={setFrom} placeholder="From — mon, 4 jan" accessibilityLabel="First day off" style={styles.input} />
        <ThemedTextInput
          value={to}
          onChangeText={setTo}
          onSubmitEditing={() => void addRange()}
          placeholder="To (optional)"
          accessibilityLabel="Last day off"
          style={styles.input}
        />
        {link('Add', () => void addRange())}
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      {upcoming.map((p) => (
        <View key={p.id} style={styles.row}>
          <ThemedText type="small" themeColor="textSecondary">
            Off {dayLabel(p.planDate)}
          </ThemedText>
          {link('Remove', () => void saveDayPlan(p.planDate, { day_off: false }))}
        </View>
      ))}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  list: {
    gap: Spacing.half,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  input: {
    flexGrow: 1,
    minWidth: 120,
  },
});
