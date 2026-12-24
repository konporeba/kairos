import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button, type ButtonVariant } from '@/components/button';
import { Choice } from '@/components/choice';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { TimeInput } from '@/components/time-input';
import { showUndo } from '@/components/undo-toast';
import { type WaitingDraft, WaitingField } from '@/components/waiting-field';
import { Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { dayLabel } from '@/lib/calendar-import';
import { parseCapture } from '@/lib/capture-parser';
import { moveToChoices, postponeStats } from '@/lib/postponements';
import { bookSlotFields, handOffFields, keepFields, slotDay } from '@/lib/stuck';
import { formatDuration, localDay, type PendingTask, type TaskFields } from '@/lib/tasks';
import { defaultFollowUp, knownPeople } from '@/lib/waiting';

const DURATIONS = [15, 30, 60, 90];

type Mode = 'closed' | 'menu' | 'handoff' | 'slot';
export type StuckOutcome = 'decided' | 'deleted';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The stuck-task prompt (S-21, FR-029) for a task postponed 3 times or more: break it down,
 * hand it off, book a slot, delete it, or keep it as is. Each choice but Delete records the
 * decision (Break down: when its steps are saved, see task-breakdown.tsx), so the prompt stays away until the task is postponed again. `compact` is one
 * "Stuck · decide" line (Today, the plan) that opens in place; `card` shows the choices at once
 * (task screen, weekly review). Show it only for a task `isStuck` says is stuck.
 */
export function StuckDecisions({
  task,
  variant,
  onDone,
  onBreakdown,
  guard,
}: {
  task: PendingTask;
  variant: 'compact' | 'card';
  onDone?: (outcome: StuckOutcome) => void;
  /** Opens the breakdown here (task screen); without it, Break down opens the task screen with it. */
  onBreakdown?: () => void;
  /** Why a decision can't be saved right now (the task screen: unsaved edits), or null. */
  guard?: () => string | null;
}) {
  const theme = useTheme();
  const { tasks, postponements, update, remove, restore, syncState } = useTasks();
  // The breakdown asks the AI: not offline (the other choices save on the device).
  const offline = syncState === 'offline';
  const [mode, setMode] = useState<Mode>(variant === 'card' ? 'menu' : 'closed');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const now = new Date();
  const today = localDay(now);
  const { count, days } = postponeStats(task.id, postponements);

  // Hand off.
  const [waiting, setWaiting] = useState<WaitingDraft>({ name: '', followUp: null, phrase: '' });
  const followPhrase = waiting.phrase.trim() ? parseCapture(waiting.phrase, now, ['time', 'priority']).dueDate : null;
  const followInvalid = waiting.phrase.trim() !== '' && followPhrase === null;
  const followDefault = defaultFollowUp(today, task.dueDate);

  // Book a slot.
  const { tomorrow, nextMonday } = moveToChoices(today);
  const [day, setDay] = useState(tomorrow);
  const [dayPhrase, setDayPhrase] = useState('');
  const [time, setTime] = useState('');
  const [minutes, setMinutes] = useState<number | null>(task.durationMinutes);

  async function save(fields: TaskFields) {
    if (saving) return;
    const blocked = guard?.();
    if (blocked) return setProblem(blocked);
    setSaving(true);
    try {
      await update(task.id, fields);
      setProblem(null);
      setMode(variant === 'card' ? 'menu' : 'closed');
      onDone?.('decided');
    } catch {
      setProblem("Couldn't save on this device. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function handOff() {
    if (followInvalid) return setProblem("Couldn't understand the follow-up date.");
    const fields = handOffFields(waiting.name, followPhrase ?? waiting.followUp ?? followDefault, now);
    if (!fields) return setProblem('Who takes it over? Type a name.');
    void save(fields);
  }

  function bookSlot() {
    let slotDate = day;
    if (dayPhrase.trim()) {
      const typed = slotDay(dayPhrase, now, today);
      if ('problem' in typed) return setProblem(typed.problem);
      slotDate = typed.date;
    }
    const result = bookSlotFields(task, { day: slotDate, time, minutes }, now, today);
    if ('problem' in result) return setProblem(result.problem);
    void save(result.fields);
  }

  async function del() {
    try {
      const subtaskIds = await remove(task.id);
      const n = subtaskIds.length;
      setProblem(null);
      showUndo(`Deleted "${task.title}"${n ? ` and ${plural(n, 'subtask')}` : ''}`, () => void restore(task.id, subtaskIds));
      onDone?.('deleted');
    } catch {
      setProblem("Couldn't delete on this device. Try again.");
    }
  }

  const link = (
    label: string,
    onPress: () => void,
    a11y = `${label}: ${task.title}`,
    disabled = false,
    icon?: IconName,
    variant: ButtonVariant = 'secondary',
  ) => <Button key={label} label={label} icon={icon} size="sm" variant={variant} accessibilityLabel={a11y} disabled={disabled} onPress={onPress} />;
  const back = () => (setMode(variant === 'card' ? 'menu' : 'closed'), setProblem(null));

  if (mode === 'closed') {
    return (
      <View style={styles.compact}>
        <Button
          label="Stuck · decide"
          icon="zap"
          size="sm"
          variant="ghost"
          accessibilityLabel={`Stuck, postponed ${count} times: decide on ${task.title}`}
          onPress={() => setMode('menu')}
          style={styles.decide}
        />
      </View>
    );
  }

  return (
    <View
      style={[styles.box, variant === 'card' ? [styles.card, { backgroundColor: theme.warningSoft }] : styles.compact]}
      role="region"
      accessibilityLabel="Stuck task">
      <View style={styles.head}>
        <Icon name="redo" size={16} color={theme.warning} />
        <ThemedText type="smallBold" style={[styles.flex, { color: variant === 'card' ? theme.warning : theme.text }]}>
          Postponed {count}× · {plural(days, 'day')}. What now?
        </ThemedText>
      </View>

      {mode === 'menu' ? (
        <View style={styles.row}>
          {link(
            offline ? 'Break down needs a connection' : 'Break down',
            () => (onBreakdown ? onBreakdown() : router.push({ pathname: '/task/[id]', params: { id: task.id, breakdown: '1' } })),
            offline ? 'Break down needs a connection' : `Break down with AI: ${task.title}`,
            offline,
            'sparkles',
            'soft',
          )}
          {link('Hand off', () => setMode('handoff'), undefined, false, 'users')}
          {link('Book a slot', () => setMode('slot'), undefined, false, 'calendar')}
          {link('Delete', () => void del(), undefined, false, 'trash', 'danger')}
          {link('Keep as is', () => void save(keepFields(now)), undefined, false, 'check', 'ghost')}
          {variant === 'compact' ? link('Close', back, 'Close the stuck prompt', false, 'x', 'ghost') : null}
        </View>
      ) : null}

      {mode === 'handoff' ? (
        <View style={styles.box}>
          <WaitingField
            draft={waiting}
            onChange={setWaiting}
            people={knownPeople(tasks, waiting.name)}
            defaultFollowUp={followDefault}
            phraseDate={followPhrase}
            phraseInvalid={followInvalid}
            count={0}
            lastOn={null}
            today={today}
            now={now}
          />
          <View style={styles.row}>
            <Button label="Hand off" icon="users" variant="primary" onPress={handOff} disabled={saving || waiting.name.trim() === ''} />
            {link('Cancel', back, 'Cancel hand off', false, undefined, 'ghost')}
          </View>
        </View>
      ) : null}

      {mode === 'slot' ? (
        <View style={styles.box}>
          <View style={styles.choices} role="radiogroup" accessibilityLabel="Slot day">
            {[
              { label: `Today (${dayLabel(today)})`, date: today },
              { label: `Tomorrow (${dayLabel(tomorrow)})`, date: tomorrow },
              ...(nextMonday !== tomorrow ? [{ label: `Next Monday (${dayLabel(nextMonday)})`, date: nextMonday }] : []),
            ].map((c) => (
              <Choice key={c.date} label={c.label} selected={!dayPhrase.trim() && day === c.date} onPress={() => (setDay(c.date), setDayPhrase(''))} />
            ))}
          </View>
          <ThemedTextInput
            value={dayPhrase}
            onChangeText={setDayPhrase}
            placeholder="Or a day — fri, 20 dec, in 3 days"
            accessibilityLabel="Slot day as words"
          />
          <TimeInput value={time} onChangeText={setTime} placeholder="Time — e.g. 10:00" accessibilityLabel="Slot time" />
          <View style={styles.choices} role="radiogroup" accessibilityLabel="Slot length">
            {DURATIONS.map((m) => (
              <Choice key={m} label={formatDuration(m)} selected={minutes === m} onPress={() => setMinutes(m)} />
            ))}
          </View>
          <View style={styles.row}>
            <Button label="Book" icon="check" variant="primary" onPress={bookSlot} disabled={saving || time.trim() === ''} />
            {link('Cancel', back, 'Cancel booking', false, undefined, 'ghost')}
          </View>
        </View>
      ) : null}

      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {problem}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.three - 4,
    borderRadius: Radius.lg,
  },
  card: {
    padding: Spacing.three,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  flex: {
    flex: 1,
  },
  compact: {
    paddingLeft: 36,
    paddingBottom: Spacing.two,
  },
  decide: {
    alignSelf: 'flex-start',
    marginLeft: -Spacing.two,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
