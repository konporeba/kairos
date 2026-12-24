import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { BuildVersion } from '@/components/build-version';
import { Button, IconButton } from '@/components/button';
import { CalendarImportButtons, useCalendarImport } from '@/components/calendar-import';
import { DayCard } from '@/components/day-card';
import { DueNow } from '@/components/due-now';
import { FollowUps } from '@/components/follow-ups';
import { HabitStrip } from '@/components/habit-strip';
import { JobWarning } from '@/components/job-warning';
import { Kicker } from '@/components/kicker';
import { Marked } from '@/components/marked';
import { MeetingEditor } from '@/components/meeting-editor';
import { NowCard } from '@/components/now-card';
import { OverloadBanner } from '@/components/overload-banner';
import { Pill } from '@/components/pill';
import { PlanSlot } from '@/components/plan-slot';
import { ProjectCard } from '@/components/project-card';
import { PromiseCard } from '@/components/promise-card';
import { RolloverNote } from '@/components/rollover-note';
import { StuckNote } from '@/components/stuck-note';
import { RunningTimerBar } from '@/components/running-timer-bar';
import { EmptyState, SectionHeader } from '@/components/section-header';
import { StreakSheet } from '@/components/streak-sheet';
import { TaskGroup } from '@/components/task-group';
import { TaskRow } from '@/components/task-row';
import { TaskScreen } from '@/components/task-screen';
import { TimeZonePrompt } from '@/components/time-zone-prompt';
import { WeeklyReviewBanner } from '@/components/weekly-review-banner';
import { WrapUpCard } from '@/components/wrap-up-card';
import { ThemedText } from '@/components/themed-text';
import { SkeletonCard, SkeletonRows } from '@/components/skeleton';
import { Spacing, WideBreakpoint } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useEstimates } from '@/hooks/use-estimates';
import { useNow } from '@/hooks/use-now';
import { useStreak } from '@/hooks/use-streak';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useWeekPlan } from '@/hooks/use-week-plan';
import { toggleScheme } from '@/lib/appearance-store';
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
 * Today's plan (S-05): a greeting with the day in one highlighted line, the day card (progress,
 * free time, meetings, streak, a map of the work day), what's on now, then the plan as a
 * timeline — meetings as busy blocks and today's tasks in time slots between them, inside the
 * work day, by priority. It re-flows on every change and every minute. Tasks that fit nowhere
 * are listed under "Doesn't fit today"; tasks done today are listed below.
 */
export default function TodayScreen() {
  const theme = useTheme();
  const scheme = useColorScheme();
  const wide = useWindowDimensions().width >= WideBreakpoint;
  const { tasks, meetings, dayPlans, settings, weekPlan, loaded, saveDayPlan, syncState } = useTasks();
  const now = useNow();
  const estimates = useEstimates();
  const date = localDay(now);
  const calendar = useCalendarImport(date);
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

  const remaining = plan.slots.filter((sl) => sl.kind === 'task' && sl.task.completedAt === null).length + plan.overflow.length;
  const meetingsLeft = plan.slots.filter((sl) => sl.kind === 'meeting').length;
  const summary = headlineOf({
    loaded,
    nothing,
    dayOff: streak.dayOff,
    over,
    wrapped: !!stored?.wrappedAt,
    unapproved: hasTasks && unapproved,
    remaining,
    done: plan.done.length,
    meetings: meetingsLeft,
  });

  return (
    <TaskScreen
      header={
        <>
          <View style={styles.topRow}>
            <Kicker>{dateLabel.format(now)}</Kicker>
            <View style={styles.links}>
              {syncState === 'offline' ? <Pill label="Offline" icon="offline" tone="warning" accessibilityLabel={OFFLINE_TEXT} /> : null}
              {wide ? null : (
                <>
                  <IconButton
                    icon={scheme === 'dark' ? 'sun' : 'moon'}
                    accessibilityLabel={scheme === 'dark' ? 'Switch to light' : 'Switch to dark'}
                    accessibilityHint="Until the next scheduled switch"
                    onPress={toggleScheme}
                  />
                  <IconButton icon="user" variant="outline" role="link" accessibilityLabel="Account" onPress={() => router.push('/account')} />
                </>
              )}
            </View>
          </View>
          <View style={styles.hero}>
            <ThemedText type="display" role="heading" aria-level={1} style={styles.heroText}>
              {greeting(now)}
              {'\n'}
              {summary.lead}
              <Marked key={summary.marked}>{summary.marked}</Marked>
            </ThemedText>
          </View>
          {loaded ? (
            <DayCard plan={plan} now={now} streak={streak} streakOpen={streakOpen} onToggleStreak={() => setStreakOpen((o) => !o)} />
          ) : (
            <SkeletonCard />
          )}
          {streakOpen ? <StreakSheet streak={streak} now={now} /> : null}
          <RunningTimerBar />
          {over ? null : <NowCard plan={plan} now={now} />}
        </>
      }>
      {hasTasks && unapproved ? (
        <Button
          label={stored?.approvedAt ? 'Approve again' : 'Approve plan'}
          icon="check"
          variant="primary"
          size="lg"
          fullWidth
          accessibilityHint="Keeps this order; tasks added later are marked new"
          onPress={() => approve()}
          style={styles.approve}
        />
      ) : null}
      <View style={styles.actions}>
        {hasTasks && !unapproved ? <Pill label="Plan approved" icon="checkCircle" tone="accent" mono={false} style={styles.approvedPill} /> : null}
        <Button
          label={`Next 7 days${weekNew > 0 ? ` · ${weekNew} new` : ''}`}
          icon="calendar"
          size="sm"
          variant="secondary"
          role="link"
          accessibilityHint="Review and approve where the coming days' tasks go"
          onPress={() => router.push('/week-plan')}
        />
        {wrapShown ? null : (
          <Button
            label={stored?.wrappedAt ? 'Wrapped up' : 'Wrap up'}
            icon={stored?.wrappedAt ? 'checkCircle' : 'sunset'}
            size="sm"
            variant="secondary"
            accessibilityHint="Close the day: what's done, what moves to the next work day"
            onPress={() => setWrapAskedOn(date)}
          />
        )}
      </View>

      {/* The cards scroll with the plan: pinned, several of them would push the capture field off a phone's screen. */}
      <View style={styles.cards}>
        <JobWarning />
        <WeeklyReviewBanner now={now} />
        <TimeZonePrompt />
        <DueNow now={now} />
        <FollowUps now={now} />
        {wrapShown ? (
          <WrapUpCard
            now={now}
            streak={streak}
            stored={stored}
            onClose={wrapForced ? closeWrap : undefined}
            onApproved={closeWrap}
          />
        ) : null}
        <PromiseCard now={now} plan={plan} />
        <ProjectCard now={now} plan={plan} />
        <OverloadBanner day={overload.day} week={overload.week} />
        <HabitStrip now={now} />
      </View>

      {loaded ? (
        <View style={styles.section}>
          <SectionHeader
            title="Your plan"
            icon="list"
            count={plan.slots.length > 0 ? `${plan.slots.filter((sl) => sl.kind === 'task').length} tasks · ${meetingsLeft} meetings` : undefined}
            hint={`Work day ${plan.hours.workStart}–${plan.hours.workEnd} · ${freeLabel(plan.freeMinutes)}`}
            right={
              <View style={styles.links}>
                <CalendarImportButtons state={calendar} />
                {editing === null ? (
                  <IconButton icon="plus" size="sm" variant="outline" accessibilityLabel="Add meeting" onPress={() => setEditing('new')} />
                ) : null}
              </View>
            }
          />
          {calendar.message ? (
            <ThemedText type="small" themeColor="textSecondary" role="status">
              {calendar.message}
            </ThemedText>
          ) : null}
          {editing === 'new' ? <MeetingEditor key="new" planDate={date} onDone={() => setEditing(null)} /> : null}
          <View>
            {plan.slots.map((slot, i) => {
              const key = slot.kind === 'task' ? slot.task.id : slot.meeting.id;
              return (
                <View key={key}>
                  {/* Next to the plan, where its meeting was tapped. */}
                  {editedMeeting && slot.kind === 'meeting' && slot.meeting.id === editing ? (
                    <View style={styles.editor}>
                      <MeetingEditor key={editing} planDate={date} meeting={editedMeeting} onDone={() => setEditing(null)} />
                    </View>
                  ) : null}
                  <PlanSlot
                    slot={slot}
                    now={now}
                    last={i === plan.slots.length - 1}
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
                </View>
              );
            })}
          </View>
        </View>
      ) : (
        <View style={styles.section}>
          <SectionHeader title="Your plan" icon="list" />
          <SkeletonRows count={4} />
        </View>
      )}

      {plan.overflow.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader
            title={over ? 'Left for tomorrow' : "Doesn't fit today"}
            icon={over ? 'sunset' : 'layers'}
            tone={over ? 'text' : 'warning'}
            count={plan.overflow.length}
            hint={over ? 'Your work day is over; these are still open.' : 'Not enough free time in your work day for these.'}
          />
          <TaskGroup>
            {plan.overflow.map((task) => (
              <View key={task.id} style={[styles.overflowRow, { borderBottomColor: theme.border }]}>
                <TaskRow task={task} now={now} bare hideList={false} />
                <RolloverNote task={task} now={now} />
                <StuckNote task={task} />
                {plan.newTaskIds.includes(task.id) ? <Pill label="New" icon="zap" tone="accent" style={styles.newMark} /> : null}
              </View>
            ))}
          </TaskGroup>
        </View>
      ) : null}

      {plan.done.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader title="Done today" icon="checkCircle" tone="accent" count={plan.done.length} />
          <TaskGroup>
            {plan.done.map((task) => (
              <TaskRow key={task.id} task={task} now={now} />
            ))}
          </TaskGroup>
        </View>
      ) : null}

      {loaded && nothing ? (
        <EmptyState icon="sunrise" title="Nothing for today" hint="Type below to capture — dates, priority and lists in plain words." />
      ) : null}

      <BuildVersion style={styles.version} />
    </TaskScreen>
  );
}

/** Morning, afternoon or evening, by the device clock. */
function greeting(now: Date): string {
  const h = now.getHours();
  return h < 5 ? 'Good night.' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
}

/**
 * The hero line under the greeting: a plain lead and the part the marker highlights,
 * e.g. "Your day is " + "ready to approve.".
 */
function headlineOf(d: {
  loaded: boolean;
  nothing: boolean;
  dayOff: boolean;
  over: boolean;
  wrapped: boolean;
  unapproved: boolean;
  remaining: number;
  done: number;
  meetings: number;
}): { lead: string; marked: string } {
  if (!d.loaded) return { lead: 'Getting your ', marked: 'day ready…' };
  if (d.dayOff) return { lead: 'A day off. ', marked: 'Rest well.' };
  if (d.nothing) return { lead: 'A clear day. ', marked: 'Capture anything below.' };
  if (d.over) return d.wrapped ? { lead: 'Day wrapped. ', marked: 'See you tomorrow.' } : { lead: "Work's over. ", marked: 'Time to wrap up.' };
  if (d.remaining === 0) return { lead: 'Today is ', marked: 'all done.' };
  if (d.unapproved) return { lead: 'Your day is ', marked: 'ready to approve.' };
  const tasks = `${d.remaining} ${d.remaining === 1 ? 'task' : 'tasks'}`;
  return { lead: d.done > 0 ? `${d.done} done, ` : 'You have ', marked: `${tasks} to go.` };
}

const styles = StyleSheet.create({
  links: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 38,
  },
  hero: {
    paddingTop: Spacing.one,
    paddingBottom: Spacing.one,
  },
  heroText: {
    fontSize: 32,
    lineHeight: 38,
  },
  approve: {
    marginBottom: Spacing.two + 2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    paddingBottom: Spacing.two + 2,
  },
  approvedPill: {
    height: 32,
    paddingHorizontal: Spacing.three - 4,
  },
  cards: {
    gap: Spacing.three - 4,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  editor: {
    paddingVertical: Spacing.two,
  },
  overflowRow: {
    borderBottomWidth: 1,
  },
  newMark: {
    marginLeft: 36,
    marginBottom: Spacing.three - 4,
  },
  section: {
    gap: Spacing.two + 2,
    paddingTop: Spacing.four,
  },
  version: {
    marginTop: 'auto',
    paddingTop: Spacing.five,
    textAlign: 'center',
  },
});
