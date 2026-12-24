import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { Pill } from '@/components/pill';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { newestFirst, type Outcome } from '@/lib/plan-days';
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

  const colourOf = (outcome: Outcome) =>
    outcome === 'hit' ? theme.accent : outcome === 'miss' ? theme.danger : outcome === 'freeze' ? theme.q4 : theme.backgroundSelected;
  const strip = [...history].reverse();

  return (
    <Card>
      <View style={styles.head}>
        <View style={[styles.flame, { backgroundColor: theme.q3Soft }]}>
          <Icon name="flame" size={20} color={theme.q3} />
        </View>
        <View style={styles.flex}>
          <ThemedText type="headline">
            {streak.streak} {streak.streak === 1 ? 'day' : 'days'} on plan
          </ThemedText>
          <ThemedText type="caption" themeColor="textSecondary">
            {streak.freezes} {streak.freezes === 1 ? 'freeze' : 'freezes'} banked · one back every {HITS_PER_FREEZE} hit days (max {MAX_FREEZES})
          </ThemedText>
        </View>
      </View>

      <View style={styles.strip} accessibilityLabel="The last 14 closed days">
        {strip.map((d) => (
          <View
            key={d.id}
            accessibilityLabel={`${dayLabel(d.day)}: ${outcomeLabel(d.outcome)}${d.outcome === 'rest' || d.outcome === 'off' ? '' : `, ${progressLabel(d)}`}`}
            style={[styles.cell, { backgroundColor: colourOf(d.outcome) }]}>
            {d.outcome === 'freeze' ? <Icon name="snowflake" size={11} color={theme.backgroundElement} /> : null}
          </View>
        ))}
        <View
          accessibilityLabel={`Today: ${streak.dayOff ? 'Day off' : streak.today === 'rest' ? 'Rest day' : progressLabel(streak.progress)}`}
          style={[styles.cell, styles.today, { borderColor: theme.accent }]}
        />
      </View>
      <View style={styles.legend}>
        {(
          [
            ['hit', 'Hit'],
            ['miss', 'Missed'],
            ['freeze', 'Freeze'],
            ['rest', 'Rest / off'],
          ] as const
        ).map(([o, label]) => (
          <View key={o} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: colourOf(o) }]} />
            <ThemedText type="caption" themeColor="textSecondary">
              {label}
            </ThemedText>
          </View>
        ))}
      </View>
      {history.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No closed days yet: each day is closed just after midnight.
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        Today · {streak.dayOff ? 'Day off' : streak.today === 'rest' ? 'Rest day' : progressLabel(streak.progress)}. A day hits the plan when every Q1 task and at least 80%
        of what you approved is done; a missed work day uses a freeze.
      </ThemedText>

      <View style={[styles.divider, { backgroundColor: theme.border }]} />
      <View style={styles.row}>
        <ThemedText type="smallBold" style={styles.flex}>
          Day off today: {streak.dayOff ? 'yes' : 'no'}
        </ThemedText>
        <Button
          label={streak.dayOff ? 'Count today' : 'Take today off'}
          icon={streak.dayOff ? 'check' : 'coffee'}
          size="sm"
          variant="secondary"
          accessibilityHint="A day off neither breaks nor extends the streak"
          onPress={() => void saveDayPlan(today, { day_off: !streak.dayOff })}
        />
      </View>

      <ThemedText type="kicker" themeColor="textSecondary">
        Days off…
      </ThemedText>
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
        <Button label="Add" icon="plus" size="sm" variant="primary" onPress={() => void addRange()} />
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
      {upcoming.map((p) => (
        <View key={p.id} style={styles.row}>
          <Pill label={`Off ${dayLabel(p.planDate)}`} icon="coffee" mono={false} />
          <Button label="Remove" size="sm" variant="ghost" onPress={() => void saveDayPlan(p.planDate, { day_off: false })} />
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
  },
  flame: {
    width: 42,
    height: 42,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: {
    flex: 1,
  },
  strip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    paddingTop: Spacing.one,
  },
  cell: {
    width: 18,
    height: 18,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  today: {
    borderWidth: 2,
    borderStyle: 'dashed',
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  divider: {
    height: 1,
    marginVertical: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  input: {
    flexGrow: 1,
    minWidth: 120,
    paddingVertical: Spacing.two,
  },
});
