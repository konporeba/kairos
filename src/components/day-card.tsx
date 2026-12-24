import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { ProgressRing } from '@/components/progress-ring';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { DayPlanResult } from '@/lib/day-plan';
import { quadrantOf } from '@/lib/priority';
import { minutesOf } from '@/lib/settings';
import { type StreakNow } from '@/lib/streak';
import type { PendingTask } from '@/lib/tasks';
import { webOnly } from '@/lib/web-style';

/** "2h 10m", "45m", "0m". */
export function hoursLabel(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest}m`;
  return rest === 0 ? `${h}h` : `${h}h ${rest}m`;
}

/**
 * The day at a glance on Today: a ring of tasks done against today's plan, free time left,
 * meetings and the plan streak (tapping it opens the history), then a map of the work day:
 * every planned slot as a coloured block (tasks in their quadrant's colour, meetings in
 * lavender) with a line at the current time.
 */
export function DayCard({
  plan,
  now,
  streak,
  streakOpen,
  onToggleStreak,
}: {
  plan: DayPlanResult<PendingTask>;
  now: Date;
  streak: StreakNow & { dayOff: boolean };
  streakOpen: boolean;
  onToggleStreak: () => void;
}) {
  const theme = useTheme();
  const taskSlots = plan.slots.filter((s) => s.kind === 'task');
  const meetings = plan.slots.filter((s) => s.kind === 'meeting');
  const open = taskSlots.filter((s) => s.kind === 'task' && s.task.completedAt === null).length + plan.overflow.length;
  const done = plan.done.length;
  const total = done + open;
  const progress = total === 0 ? 0 : done / total;

  const dayStart = minutesOf(plan.hours.workStart);
  const dayEnd = minutesOf(plan.hours.workEnd);
  const span = Math.max(1, dayEnd - dayStart);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const at = (min: number) => Math.max(0, Math.min(100, ((min - dayStart) / span) * 100));
  const nowInside = nowMin >= dayStart && nowMin <= dayEnd;

  const streakState =
    streak.today === 'off'
      ? 'Day off'
      : streak.today === 'rest'
        ? 'Rest day'
        : streak.today === 'unapproved'
          ? 'Not counted yet'
          : streak.today === 'hit'
            ? 'Hit today'
            : streak.today === 'at-risk'
              ? 'Q1 open'
              : 'On track';

  return (
    <Card style={styles.card}>
      <View style={styles.top}>
        <ProgressRing
          progress={progress}
          size={64}
          stroke={7}
          accessibilityLabel={total === 0 ? 'Nothing planned today' : `${done} of ${total} tasks done today`}>
          <ThemedText type="mono" style={[styles.percent, { color: theme.text }]}>
            {total === 0 ? '—' : `${Math.round(progress * 100)}%`}
          </ThemedText>
        </ProgressRing>
        <View style={styles.flex}>
          <ThemedText type="kicker" themeColor="textSecondary">
            Today&apos;s progress
          </ThemedText>
          <ThemedText type="headline" style={styles.progressText}>
            {total === 0 ? 'Nothing planned' : `${done} of ${total} done`}
          </ThemedText>
          <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
            {streak.progress.q1Planned > 0 ? `Q1 ${streak.progress.q1Done}/${streak.progress.q1Planned} · ` : ''}
            {open === 0 ? 'nothing left' : `${open} open`}
          </ThemedText>
        </View>
      </View>

      <View style={[styles.stats, { borderColor: theme.border }]}>
        <Stat icon="clock" label="Free" value={plan.freeMinutes <= 0 ? 'None' : hoursLabel(plan.freeMinutes)} />
        <View style={[styles.rule, { backgroundColor: theme.border }]} />
        <Stat icon="users" label="Meetings" value={String(meetings.length)} />
        <View style={[styles.rule, { backgroundColor: theme.border }]} />
        <Pressable
          role="button"
          accessibilityLabel={`Plan streak ${streak.streak} days, ${streak.freezes} freezes left. Today: ${streakState}`}
          accessibilityHint={streakOpen ? 'Hides the streak history' : 'Shows the last 14 days and days off'}
          accessibilityState={{ expanded: streakOpen }}
          onPress={onToggleStreak}
          style={(state) => [
            styles.stat,
            styles.streak,
            { backgroundColor: streakOpen ? theme.q3Soft : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent' },
          ]}>
          <View style={styles.statHead}>
            <Icon name="flame" size={13} color={theme.q3} />
            <ThemedText type="kicker" themeColor="textSecondary" style={styles.statLabel}>
              Streak
            </ThemedText>
            <Icon name={streakOpen ? 'chevronUp' : 'chevronDown'} size={12} color={theme.textTertiary} />
          </View>
          <ThemedText type="headline" style={styles.statValue} numberOfLines={1}>
            {streak.streak}
            <ThemedText type="caption" style={{ color: streak.today === 'at-risk' ? theme.danger : theme.textSecondary }}>
              {'  '}
              {streakState}
            </ThemedText>
          </ThemedText>
        </Pressable>
      </View>

      <View style={styles.mapWrap} accessibilityLabel={`Work day ${plan.hours.workStart} to ${plan.hours.workEnd}`}>
        <View style={[styles.map, { backgroundColor: theme.backgroundSelected }]}>
          {plan.slots.map((s) => {
            const left = at(minutesOf(s.start));
            const right = at(minutesOf(s.end));
            if (right <= left) return null;
            const colour =
              s.kind === 'meeting'
                ? theme.q2
                : s.task.completedAt
                  ? theme.accent
                  : quadrantColours(theme, quadrantOf(s.task, now).quadrant).fg;
            return (
              <View
                key={s.kind === 'task' ? s.task.id : s.meeting.id}
                style={[
                  styles.block,
                  { left: `${left}%`, width: `${right - left}%`, backgroundColor: colour, opacity: s.kind === 'meeting' ? 0.9 : 0.75 },
                  s.kind === 'meeting' ? stripes(theme.backgroundElement) : null,
                ]}
              />
            );
          })}
          {nowInside ? (
            <View style={[styles.past, { width: `${at(nowMin)}%`, backgroundColor: theme.backgroundElement }]} />
          ) : null}
        </View>
        {nowInside ? (
          <View style={[styles.now, { left: `${at(nowMin)}%` }]}>
            <View style={[styles.nowLine, { backgroundColor: theme.text }]} />
          </View>
        ) : null}
        <View style={styles.scale}>
          <ThemedText type="mono" themeColor="textTertiary">
            {plan.hours.workStart}
          </ThemedText>
          {nowInside ? (
            <ThemedText type="mono" style={{ color: theme.text }}>
              Now {String(now.getHours()).padStart(2, '0')}:{String(now.getMinutes()).padStart(2, '0')}
            </ThemedText>
          ) : null}
          <ThemedText type="mono" themeColor="textTertiary">
            {plan.hours.workEnd}
          </ThemedText>
        </View>
      </View>
    </Card>
  );
}

function stripes(colour: string): ViewStyle {
  return webOnly<ViewStyle>({
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 5px, ${colour}40 5px 7px)`,
  });
}

function Stat({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.stat}>
      <View style={styles.statHead}>
        <Icon name={icon} size={13} color={theme.textSecondary} />
        <ThemedText type="kicker" themeColor="textSecondary" style={styles.statLabel}>
          {label}
        </ThemedText>
      </View>
      <ThemedText type="headline" style={styles.statValue} numberOfLines={1}>
        {value}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.three,
    padding: Spacing.three + 2,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  flex: {
    flex: 1,
    gap: 2,
  },
  percent: {
    fontSize: 14,
    lineHeight: 16,
    fontWeight: 600,
  },
  progressText: {
    fontSize: 20,
    lineHeight: 26,
  },
  stats: {
    flexDirection: 'row',
    alignItems: 'stretch',
    paddingVertical: Spacing.two + 2,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  rule: {
    width: 1,
    marginHorizontal: Spacing.two + 2,
  },
  stat: {
    flex: 1,
    gap: 3,
  },
  streak: {
    flex: 1.3,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.two,
    marginHorizontal: -Spacing.two,
    marginVertical: -Spacing.one,
    paddingVertical: Spacing.one,
    ...webOnly<ViewStyle>({ cursor: 'pointer', transitionProperty: 'background-color', transitionDuration: '150ms' }),
  },
  statHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statLabel: {
    fontSize: 9.5,
    letterSpacing: 1,
  },
  statValue: {
    fontSize: 19,
    lineHeight: 24,
    fontWeight: 600,
  },
  mapWrap: {
    gap: 6,
  },
  map: {
    height: 14,
    borderRadius: 7,
    overflow: 'hidden',
  },
  block: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 3,
    borderLeftWidth: 1.5,
    borderRightWidth: 1.5,
    borderColor: 'transparent',
  },
  past: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    opacity: 0.55,
  },
  now: {
    position: 'absolute',
    top: -4,
    height: 22,
    width: 2,
    marginLeft: -1,
  },
  nowLine: {
    flex: 1,
    borderRadius: 1,
  },
  scale: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
});
