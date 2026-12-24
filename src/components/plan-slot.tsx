import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { Pill } from '@/components/pill';
import { RolloverNote } from '@/components/rollover-note';
import { StuckNote } from '@/components/stuck-note';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { quadrantColours, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { Slot } from '@/lib/day-plan';
import { quadrantOf } from '@/lib/priority';
import { minutesOf, typedTime } from '@/lib/settings';
import type { PendingTask } from '@/lib/tasks';
import { shortMinutes } from '@/lib/time-entries';

export type SlotActions = {
  /** Undefined when the task can't move that way. */
  moveUp?: () => void;
  moveDown?: () => void;
  pin: (at: string) => void;
  /** Why a pin at this time would not hold (outside the work day, already over), or null. */
  pinProblem: (at: string) => string | null;
  unpin: () => void;
};

/**
 * One slot of the day plan on the timeline: its times, a rail dot in the task's quadrant colour
 * (lavender for a meeting), then the task card or the meeting block. Past slots fade; the slot
 * running now is ringed in mint with a progress bar. A task's "⋯" opens Move up / Move down /
 * Pin time / Unpin.
 */
export function PlanSlot({
  slot,
  now,
  onEditMeeting,
  actions,
  last = false,
}: {
  slot: Slot<PendingTask>;
  now: Date;
  onEditMeeting: () => void;
  actions?: SlotActions;
  /** The last slot of the day: the rail stops at its dot. */
  last?: boolean;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [pinAt, setPinAt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const startMin = minutesOf(slot.start);
  const endMin = minutesOf(slot.end);
  const phase: 'past' | 'now' | 'later' = endMin <= nowMin ? 'past' : startMin <= nowMin ? 'now' : 'later';
  const elapsed = phase === 'now' && endMin > startMin ? (nowMin - startMin) / (endMin - startMin) : 0;
  const done = slot.kind === 'task' && slot.task.completedAt !== null;
  const dotColour =
    slot.kind === 'meeting' ? theme.q2 : phase === 'now' ? theme.accent : quadrantColours(theme, quadrantOf(slot.task, now).quadrant).fg;

  const time = (
    <View style={styles.time}>
      <ThemedText type="mono" style={[styles.start, { color: phase === 'now' ? theme.accent : theme.text }]}>
        {slot.start}
      </ThemedText>
      <ThemedText type="mono" themeColor="textTertiary" style={styles.end}>
        {slot.end}
      </ThemedText>
    </View>
  );
  const rail = (
    <View style={styles.rail}>
      <View
        style={[
          styles.dot,
          { borderColor: dotColour, backgroundColor: phase === 'past' || done ? dotColour : theme.background },
          phase === 'now' ? { boxShadow: `0 0 0 4px ${theme.accentSoft}` } : null,
        ]}
      />
      {last ? null : <View style={[styles.line, { backgroundColor: theme.border }]} />}
    </View>
  );

  if (slot.kind === 'meeting') {
    const m = slot.meeting;
    return (
      <View style={[styles.row, phase === 'past' ? styles.past : null]}>
        {time}
        {rail}
        <View style={styles.body}>
          <Card
            tone="q2"
            role="button"
            accessibilityLabel={`Meeting${m.title ? ` ${m.title}` : ''}, ${slot.start} to ${slot.end}. Edit`}
            onPress={onEditMeeting}
            style={styles.meeting}>
            <View style={styles.meetingLine}>
              <Icon name="users" size={16} color={theme.q2} />
              <ThemedText type="smallBold" style={[styles.flex, { color: theme.text }]} numberOfLines={1}>
                {m.title || 'Meeting'}
              </ThemedText>
              {phase === 'now' ? <Pill label="Now" colours={{ fg: theme.onInk, bg: theme.q2 }} /> : null}
            </View>
            <ThemedText type="caption" style={{ color: theme.q2 }}>
              Busy · {durationLabel(endMin - startMin)}
              {m.source === 'screenshot' ? ' · from screenshot' : ''}
            </ThemedText>
            {phase === 'now' ? <Progress value={elapsed} colour={theme.q2} track={theme.backgroundElement} /> : null}
          </Card>
        </View>
      </View>
    );
  }

  type Note = { label: string; icon: IconName; tone?: 'accent' };
  const notes: Note[] = [];
  if (slot.fixed) notes.push({ label: 'At its start time', icon: 'clock' });
  if (slot.pinned) notes.push({ label: 'Pinned', icon: 'pin' });
  if (slot.fill) notes.push({ label: 'Fills best hours', icon: 'sparkles', tone: 'accent' });
  if (slot.estimated) notes.push({ label: `~${shortMinutes(slot.minutes)}`, icon: 'timer' });
  if (slot.isNew) notes.push({ label: 'New', icon: 'zap', tone: 'accent' });

  const title = slot.task.title;
  const close = () => {
    setOpen(false);
    setPinAt(null);
    setProblem(null);
  };
  const action = (label: string, icon: IconName, onPress: () => void, hint?: string) => (
    <Button
      key={label}
      label={label}
      icon={icon}
      size="sm"
      variant="secondary"
      accessibilityLabel={`${label}: ${title}`}
      accessibilityHint={hint}
      onPress={onPress}
    />
  );

  return (
    <View style={[styles.row, phase === 'past' && !done ? styles.past : null]}>
      {time}
      {rail}
      <View style={styles.body}>
        <Card padded={false} selected={phase === 'now' && !done} style={styles.taskCard}>
          <View style={styles.taskLine}>
            <View style={styles.flex}>
              <TaskRow task={slot.task} now={now} bare hideList={false} hideBadge />
            </View>
            {actions && !slot.fixed && !slot.fill ? (
              <IconButton
                icon="more"
                size="sm"
                accessibilityLabel={`Adjust "${title}" in the plan`}
                onPress={() => (open ? close() : setOpen(true))}
                style={styles.more}
              />
            ) : null}
          </View>
          <View style={styles.extras}>
            <RolloverNote task={slot.task} now={now} />
            <StuckNote task={slot.task} />
          </View>
          {open && actions ? (
            <View style={styles.actions}>
              {pinAt === null ? (
                <>
                  {actions.moveUp ? action('Move up', 'arrowUp', () => (actions.moveUp?.(), close())) : null}
                  {actions.moveDown ? action('Move down', 'arrowDown', () => (actions.moveDown?.(), close())) : null}
                  {slot.pinned
                    ? action('Unpin', 'pin', () => (actions.unpin(), close()))
                    : action('Pin time', 'pin', () => setPinAt(''), 'Keeps it at a time you choose')}
                </>
              ) : (
                <>
                  <TimeInput
                    accessibilityLabel={`Pin "${title}" at`}
                    value={pinAt}
                    autoFocus
                    placeholder={slot.start}
                    onChangeText={setPinAt}
                    onSubmitEditing={() => savePin()}
                    style={styles.pinInput}
                  />
                  <Button label="Pin" size="sm" variant="primary" accessibilityLabel={`Pin: ${title}`} onPress={savePin} />
                  <Button label="Cancel" size="sm" variant="ghost" accessibilityLabel={`Cancel: ${title}`} onPress={close} />
                </>
              )}
              {problem ? (
                <ThemedText type="small" role="alert" style={[styles.problem, { color: theme.danger }]}>
                  {problem}
                </ThemedText>
              ) : null}
            </View>
          ) : null}
          {notes.length > 0 || slot.conflict ? (
            <View style={styles.notes}>
              {slot.conflict ? <Pill label="Clashes with another item" icon="alert" tone="danger" mono={false} /> : null}
              {notes.map((n) => (
                <Pill key={n.label} label={n.label} icon={n.icon} tone={n.tone ?? 'neutral'} mono={false} />
              ))}
            </View>
          ) : null}
          {phase === 'now' && !done ? (
            <View style={styles.progressPad}>
              <Progress value={elapsed} colour={theme.accent} track={theme.backgroundSelected} />
            </View>
          ) : null}
        </Card>
      </View>
    </View>
  );

  function savePin() {
    const at = typedTime(pinAt === '' ? slot.start : pinAt);
    if (!at) {
      setProblem('Use a time like 15:00.');
      return;
    }
    const why = actions?.pinProblem(at);
    if (why) {
      setProblem(why);
      return;
    }
    actions?.pin(at);
    close();
  }
}

/** "30 min", "1 h", "1 h 30". */
function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m}`;
}

/** A thin bar for how far through the current slot the day is. */
function Progress({ value, colour, track }: { value: number; colour: string; track: string }) {
  return (
    <View style={[styles.track, { backgroundColor: track }]} accessibilityLabel={`${Math.round(value * 100)}% through`}>
      <View style={[styles.fill, { backgroundColor: colour, width: `${Math.max(4, Math.min(100, value * 100))}%` }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  past: {
    opacity: 0.55,
  },
  time: {
    width: 42,
    paddingTop: Spacing.three - 2,
    gap: 2,
  },
  start: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: 600,
  },
  end: {
    fontSize: 11,
    lineHeight: 14,
  },
  rail: {
    width: 18,
    alignItems: 'center',
  },
  dot: {
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2.5,
    marginTop: Spacing.three + 1,
  },
  line: {
    flex: 1,
    width: 2,
    borderRadius: 1,
    marginTop: 4,
    marginBottom: -Spacing.three - 2,
  },
  body: {
    flex: 1,
    paddingBottom: Spacing.two + 2,
    paddingLeft: Spacing.one,
  },
  flex: {
    flex: 1,
  },
  taskCard: {
    paddingHorizontal: Spacing.three - 4,
    paddingBottom: Spacing.one,
    gap: 0,
  },
  taskLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  more: {
    marginTop: Spacing.two + 1,
    marginRight: -Spacing.one,
  },
  extras: {},
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: 36,
    paddingBottom: Spacing.three - 4,
  },
  problem: {
    width: '100%',
  },
  pinInput: {
    width: 84,
    paddingVertical: 6,
  },
  notes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingLeft: 36,
    paddingBottom: Spacing.three - 4,
  },
  progressPad: {
    paddingLeft: 36,
    paddingBottom: Spacing.three - 4,
    paddingRight: Spacing.one,
  },
  track: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 2,
  },
  meeting: {
    paddingVertical: Spacing.three - 4,
    gap: 6,
  },
  meetingLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
