import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { parseCapture } from '@/lib/capture-parser';
import {
  describeRepeat,
  isPlain,
  kindOf,
  MAX_INTERVAL,
  presetDraft,
  REPEAT_KIND_LABEL,
  REPEAT_KINDS,
  type RepeatDraft,
  type RepeatFrom,
  WEEKDAY_SHORT,
} from '@/lib/recurrence';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function untilLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTH_SHORT[m - 1]} ${y}`;
}

/** Back to counting from the due date: weekly and monthly get their day again (keeping N and the end). */
function presetKeep(draft: RepeatDraft, day: string): RepeatDraft {
  if (draft.byDay?.length || draft.byMonthDay !== undefined) return draft;
  const preset = presetDraft(draft.freq === 'weekly' ? 'weekly' : 'monthly', day);
  return { ...preset, interval: draft.interval, ...(draft.until ? { until: draft.until } : {}) };
}

const UNIT: Record<RepeatDraft['freq'], [string, string]> = {
  daily: ['day', 'days'],
  weekly: ['week', 'weeks'],
  monthly: ['month', 'months'],
  yearly: ['year', 'years'],
};

/**
 * The task's repeat (S-10), under the due date: None / Daily / Every weekday / Weekly (day chips) /
 * Monthly (day N or last day) / Yearly, every N, an optional end date, and — for plain rules —
 * whether the next copy counts from the due date or from completion. The anchor is the due date.
 * Picking a repeat on a task with no due date sets the due date (the editor does, via onChange).
 */
export function RepeatField({
  draft,
  from,
  day,
  now,
  onChange,
}: {
  draft: RepeatDraft | null;
  from: RepeatFrom;
  /** The due date, or today when there is none: presets are built around it. */
  day: string;
  now: Date;
  onChange: (draft: RepeatDraft | null, from: RepeatFrom) => void;
}) {
  const theme = useTheme();
  const [intervalText, setIntervalText] = useState(draft && draft.interval > 1 ? String(draft.interval) : '');
  // An existing end date shows as typed text ("31 Mar 2027"), which the date parser reads back.
  const [untilText, setUntilText] = useState(() => (draft?.until ? untilLabel(draft.until) : ''));
  const [untilProblem, setUntilProblem] = useState<string | null>(null);
  const kind = draft ? kindOf(draft) : null;

  const pick = (next: (typeof REPEAT_KINDS)[number] | null) => {
    setIntervalText('');
    if (next === null) return onChange(null, 'due');
    const preset = presetDraft(next, day);
    onChange(draft?.until ? { ...preset, until: draft.until } : preset, isPlain({ ...preset, start: day }) ? from : 'due');
  };

  const setInterval = (text: string) => {
    setIntervalText(text);
    if (!draft) return;
    const n = text.trim() === '' ? 1 : /^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : NaN;
    if (Number.isInteger(n) && n >= 1 && n <= MAX_INTERVAL) onChange({ ...draft, interval: n }, from);
  };

  const toggleDay = (d: number) => {
    if (!draft) return;
    const days = draft.byDay ?? [];
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b);
    if (next.length > 0) onChange({ ...draft, byDay: next }, 'due');
  };

  const setUntil = (text: string) => {
    setUntilText(text);
    if (!draft) return;
    if (!text.trim()) {
      setUntilProblem(null);
      const { until: _until, ...rest } = draft;
      return onChange(rest, from);
    }
    const date = parseCapture(text, now, ['time', 'priority']).dueDate;
    if (!date || date < day) return setUntilProblem('Pick an end date on or after the due date.');
    setUntilProblem(null);
    onChange({ ...draft, until: date }, from);
  };

  // From completion counts plain steps only: choosing it drops the weekdays or month day.
  const fromCompletion = () => {
    if (!draft) return;
    const { byDay: _byDay, byMonthDay: _byMonthDay, ...plain } = draft;
    onChange(plain, 'completion');
  };

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Repeat</ThemedText>
      <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Repeat">
        <Choice label="None" selected={kind === null} onPress={() => pick(null)} />
        {REPEAT_KINDS.map((k) => (
          <Choice key={k} label={REPEAT_KIND_LABEL[k]} selected={kind === k} onPress={() => pick(k)} />
        ))}
      </View>

      {draft && kind === 'weekly' ? (
        <View style={choiceStyles.choices} role="group" accessibilityLabel="Repeat on">
          {WEEKDAY_SHORT.map((label, i) => (
            <Choice key={label} label={label} selected={(draft.byDay ?? []).includes(i + 1)} onPress={() => toggleDay(i + 1)} />
          ))}
        </View>
      ) : null}

      {draft && kind === 'monthly' ? (
        <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Day of the month">
          <Choice
            label={`On day ${Number(day.slice(8))}`}
            selected={draft.byMonthDay !== undefined && draft.byMonthDay !== -1}
            onPress={() => onChange({ ...draft, byMonthDay: Number(day.slice(8)) }, 'due')}
          />
          <Choice label="On the last day" selected={draft.byMonthDay === -1} onPress={() => onChange({ ...draft, byMonthDay: -1 }, 'due')} />
        </View>
      ) : null}

      {draft && kind !== 'weekdays' ? (
        <View style={styles.row}>
          <ThemedText type="small">Every</ThemedText>
          <ThemedTextInput
            value={intervalText}
            onChangeText={setInterval}
            placeholder="1"
            keyboardType="number-pad"
            accessibilityLabel="Repeat every"
            style={styles.interval}
          />
          <ThemedText type="small">{UNIT[draft.freq][draft.interval === 1 ? 0 : 1]}</ThemedText>
        </View>
      ) : null}

      {draft ? (
        <>
          <ThemedTextInput
            value={untilText}
            onChangeText={setUntil}
            placeholder="Ends on (optional) — e.g. 31 mar"
            accessibilityLabel="Ends on"
          />
          {untilProblem ? (
            <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
              {untilProblem}
            </ThemedText>
          ) : null}
          {kind !== 'weekdays' ? (
            <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Repeat from">
              <Choice
                label="From due date"
                selected={from === 'due' || !isPlain({ ...draft, start: day })}
                onPress={() => onChange(draft.freq === 'weekly' || draft.freq === 'monthly' ? presetKeep(draft, day) : draft, 'due')}
              />
              <Choice
                label="From completion"
                selected={from === 'completion' && isPlain({ ...draft, start: day })}
                onPress={fromCompletion}
              />
            </View>
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            {describeRepeat({ ...draft, start: day }, from)} · next copy when done
          </ThemedText>
          <Pressable role="button" onPress={() => pick(null)}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              Stop repeating
            </ThemedText>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  interval: {
    width: 64,
  },
});
