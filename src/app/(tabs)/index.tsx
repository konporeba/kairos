import { Link, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { BuildVersion } from '@/components/build-version';
import { CalendarImport } from '@/components/calendar-import';
import { DueNow } from '@/components/due-now';
import { FollowUps } from '@/components/follow-ups';
import { HabitStrip } from '@/components/habit-strip';
import { JobWarning } from '@/components/job-warning';
import { MeetingEditor } from '@/components/meeting-editor';
import { OverloadBanner } from '@/components/overload-banner';
import { PlanSlot } from '@/components/plan-slot';
import { ProjectCard } from '@/components/project-card';
import { PromiseCard } from '@/components/promise-card';
import { RolloverNote } from '@/components/rollover-note';
import { StuckNote } from '@/components/stuck-note';
import { RunningTimerBar } from '@/components/running-timer-bar';
import { StreakBar } from '@/components/streak-bar';
import { StreakSheet } from '@/components/streak-sheet';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { TimeZonePrompt } from '@/components/time-zone-prompt';
import { WeeklyReviewBanner } from '@/components/weekly-review-banner';
import { WrapUpCard } from '@/components/wrap-up-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useEstimates } from '@/hooks/use-estimates';
import { useNow } from '@/hooks/use-now';
import { useStreak } from '@/hooks/use-streak';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useWeekPlan } from '@/hooks/use-week-plan';
import { OFFLINE_TEXT } from '@/lib/chat';
import { buildDayPlan, canMove, dayIsOver, movedOrder, needsApproval, pinFits, plannedOrder } from '@/lib/day-plan';
import { minutesOf } from '@/lib/settings';
import { planFor } from '@/lib/day-plans';
import { overloadOf } from '@/lib/overload';
import { approvalSets, wrapUpDue } from '@/lib/streak';
import { localDay } from '@/lib/tasks';

const dateLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

function freeLabel(minutes: number): string {
  if (minutes <= 0) return 'No free time left today';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h > 0 ? `${h}h` : ''}${h > 0 && m > 0 ? ' ' : ''}${m > 0 ? `${m}m` : ''} free`;
}

/**
 * Today's plan (S-05): meetings as busy blocks and today's tasks in time slots between them,
 * inside the work day, by priority. It re-flows on every change and every minute. Tasks that
 * fit nowhere are listed under "Doesn't fit today"; tasks done today are listed below.
 */
export default function TodayScreen() {
  const theme = useTheme();
  const { tasks, meetings, dayPlans, settings, weekPlan, loaded, saveDayPlan, syncState } = useTasks();
  const now = useNow();
  const estimates = useEstimates();
  const date = localDay(now);
  const stored = useMemo(() => planFor(dayPlans, date), [dayPlans, date]);
  // Tasks an approved wrap-up moves leave the plan at once, before the server has moved them.
  const planTasks = useMemo(() => {
    const moving = new Set(stored?.wrapMoves ?? []);
    return moving.size > 0 ? tasks.filter((t) => !moving.has(t.id)) : tasks;
  }, [tasks, stored]);
  const plan = useMemo(
    () => buildDayPlan({ tasks: planTasks, meetings, settings, plan: stored, now, estimates }),
    [planTasks, meetings, settings, stored, now, estimates],
  );
  const overload = useMemo(
    () => overloadOf({ tasks: planTasks, meetings, settings, plan: stored, now, estimates }, plan),
    [planTasks, meetings, settings, stored, now, estimates, plan],
  );
  const streak = useStreak(now);
  const [streakOpen, setStreakOpen] = useState(false);
  // The wrap-up shows by itself from an hour before work end; the link or its push (?wrapup=1)
  // opens it for that day only. Once approved, its one-line summary stays for the day.
  const { wrapup } = useLocalSearchParams<{ wrapup?: string }>();
  const [wrapAskedOn, setWrapAskedOn] = useState<string | null>(null);
  if (wrapup === '1' && wrapAskedOn !== date) setWrapAskedOn(date);
  useEffect(() => {
    if (wrapup === '1') router.setParams({ wrapup: undefined });
  }, [wrapup]);
  const wrapForced = wrapAskedOn === date;
  const wrapShown = wrapForced || !!stored?.wrappedAt || wrapUpDue(now, plan.hours.workEnd, streak);
  const closeWrap = () => setWrapAskedOn(null);
  const week = useWeekPlan(now, undefined, plan);
  const weekNew = weekPlan?.approvedAt ? week.newTaskIds.length : 0;
  const over = dayIsOver(plan, now);
  const unapproved = needsApproval(plan, stored);
  const hasTasks = plan.slots.some((s) => s.kind === 'task') || plan.overflow.length > 0;
  // Every approval (Approve, Approve again, moving a task) also adds the slotted tasks to what
  // the day committed to (S-22 streak); they are never removed.
  const approve = (taskOrder = plannedOrder(plan)) =>
    void saveDayPlan(date, {
      task_order: taskOrder,
      approved_at: new Date().toISOString(),
      ...approvalSets(plan, now, stored),
    });
  const setPin = (taskId: string, at: string | null) => {
    const pins = { ...(stored?.pins ?? {}) };
    if (at) pins[taskId] = at;
    else delete pins[taskId];
    void saveDayPlan(date, { pins });
  };
  // 'new' = adding a meeting, a meeting id = editing it.
  const [editing, setEditing] = useState<string | null>(null);
  const editedMeeting = editing && editing !== 'new' ? meetings.find((m) => m.id === editing) : undefined;
  const nothing = plan.slots.length === 0 && plan.overflow.length === 0 && plan.done.length === 0;

  return (
    <TaskScreen
      header={
        <>
          <ThemedView style={styles.header}>
            <ThemedView style={styles.topRow}>
              <ThemedText type="small" themeColor="textSecondary">
                {dateLabel.format(now)}
              </ThemedText>
              <ThemedView style={styles.links}>
                {syncState === 'offline' ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    {OFFLINE_TEXT}
                  </ThemedText>
                ) : (
                  <Link href="/chat">
                    <ThemedText type="small" style={{ color: theme.accent }}>
                      Chat
                    </ThemedText>
                  </Link>
                )}
                <Link href="/account">
                  <ThemedText type="small" style={{ color: theme.accent }}>
                    Account
                  </ThemedText>
                </Link>
              </ThemedView>
            </ThemedView>
            <ThemedText type="subtitle">Today</ThemedText>
            <ThemedView style={styles.topRow}>
              <ThemedText type="small" themeColor="textSecondary">
                Work day {plan.hours.workStart}–{plan.hours.workEnd} · {freeLabel(plan.freeMinutes)}
              </ThemedText>
              {editing === null ? (
                <Pressable role="button" onPress={() => setEditing('new')}>
                  <ThemedText type="small" style={{ color: theme.accent }}>
                    Add meeting
                  </ThemedText>
                </Pressable>
              ) : null}
            </ThemedView>
            <StreakBar streak={streak} open={streakOpen} onToggle={() => setStreakOpen((o) => !o)} />
          </ThemedView>
          {streakOpen ? <StreakSheet streak={streak} now={now} /> : null}
          <RunningTimerBar />
        </>
      }>
      {editing === 'new' ? <MeetingEditor key="new" planDate={date} onDone={() => setEditing(null)} /> : null}

      {/* The cards scroll with the plan: pinned, several of them would push the capture field off a phone's screen. */}
      <View style={styles.cards}>
        <JobWarning />
        <WeeklyReviewBanner now={now} />
        <TimeZonePrompt />
        <DueNow now={now} />
        <FollowUps now={now} />
        <HabitStrip now={now} />
        {wrapShown ? (
          <WrapUpCard
            now={now}
            streak={streak}
            stored={stored}
            onClose={wrapForced ? closeWrap : undefined}
            onApproved={closeWrap}
          />
        ) : (
          <Pressable role="button" accessibilityHint="Close the day: what's done, what moves to the next work day" onPress={() => setWrapAskedOn(date)}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              {stored?.wrappedAt ? '✓ Wrapped up' : 'Wrap up'}
            </ThemedText>
          </Pressable>
        )}
        <PromiseCard now={now} plan={plan} />
        <ProjectCard now={now} plan={plan} />
        <OverloadBanner day={overload.day} week={overload.week} />
        <CalendarImport date={date} />
        {hasTasks ? (
          unapproved ? (
            <Pressable
              role="button"
              accessibilityHint="Keeps this order; tasks added later are marked new"
              onPress={() => approve()}
              style={[styles.approve, { backgroundColor: theme.accent }]}>
              <ThemedText type="smallBold" style={{ color: theme.onAccent }}>
                {stored?.approvedAt ? 'Approve again' : 'Approve plan'}
              </ThemedText>
            </Pressable>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              ✓ Plan approved
            </ThemedText>
          )
        ) : null}
        <Link href="/week-plan" accessibilityHint="Review and approve where the coming days' tasks go">
          <ThemedText type="small" style={{ color: theme.accent }}>
            Plan next 7 days{weekNew > 0 ? ` · ${weekNew} new` : ''}
          </ThemedText>
        </Link>
      </View>

      {/* Next to the plan, where its meeting was tapped. */}
      {editedMeeting ? (
        <MeetingEditor key={editing} planDate={date} meeting={editedMeeting} onDone={() => setEditing(null)} />
      ) : null}

      {plan.slots.map((slot) => (
        <PlanSlot
          key={slot.kind === 'task' ? slot.task.id : slot.meeting.id}
          slot={slot}
          now={now}
          onEditMeeting={() => slot.kind === 'meeting' && setEditing(slot.meeting.id)}
          actions={
            slot.kind === 'task'
              ? {
                  moveUp:
                    canMove(slot) && movedOrder(plan, slot.task.id, 'up')
                      ? () => approve(movedOrder(plan, slot.task.id, 'up') ?? undefined)
                      : undefined,
                  moveDown:
                    canMove(slot) && movedOrder(plan, slot.task.id, 'down')
                      ? () => approve(movedOrder(plan, slot.task.id, 'down') ?? undefined)
                      : undefined,
                  pin: (at) => setPin(slot.task.id, at),
                  pinProblem: (at) => {
                    const minutes = slot.minutes;
                    if (!pinFits(minutesOf(at), minutes, plan.hours)) {
                      return `Pick a time inside your work day (${plan.hours.workStart}–${plan.hours.workEnd}).`;
                    }
                    if (minutesOf(at) + minutes <= now.getHours() * 60 + now.getMinutes()) {
                      return 'That time is already over today.';
                    }
                    return null;
                  },
                  unpin: () => setPin(slot.task.id, null),
                }
              : undefined
          }
        />
      ))}

      {plan.overflow.length > 0 ? (
        <ThemedView style={styles.section}>
          <ThemedText type="smallBold">{over ? 'Left for tomorrow' : "Doesn't fit today"}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {over ? 'Your work day is over; these are still open.' : 'Not enough free time in your work day for these.'}
          </ThemedText>
          {plan.overflow.map((task) => (
            <View key={task.id}>
              <TaskRow task={task} now={now} />
              <RolloverNote task={task} now={now} />
              <StuckNote task={task} />
              {plan.newTaskIds.includes(task.id) ? (
                <ThemedText type="small" themeColor="textSecondary" style={styles.newMark}>
                  New
                </ThemedText>
              ) : null}
            </View>
          ))}
        </ThemedView>
      ) : null}

      {plan.done.length > 0 ? (
        <ThemedView style={styles.section}>
          <ThemedText type="smallBold">Done today</ThemedText>
          {plan.done.map((task) => (
            <TaskRow key={task.id} task={task} now={now} />
          ))}
        </ThemedView>
      ) : null}

      {loaded && nothing ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">Nothing for today</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Type below to capture.
          </ThemedText>
        </ThemedView>
      ) : null}

      <BuildVersion style={styles.version} />
    </TaskScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.half,
  },
  links: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
  },
  cards: {
    gap: Spacing.three,
    paddingBottom: Spacing.three,
  },
  newMark: {
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.two,
  },
  approve: {
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  section: {
    gap: Spacing.one,
    paddingTop: Spacing.three,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  version: {
    marginTop: 'auto',
    paddingTop: Spacing.four,
    textAlign: 'center',
  },
});
