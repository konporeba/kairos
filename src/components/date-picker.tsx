import { type ReactNode, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { Button, IconButton } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
import { Segmented } from '@/components/segmented';
import { Sheet } from '@/components/sheet';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  addDays,
  EMPTY_WHEN,
  fromMinutes,
  fromRange,
  monthGrid,
  monthOf,
  monthTitle,
  parseTime,
  quickDays,
  type Range,
  rangeOf,
  repeatLabel,
  repeatPresets,
  shiftMonth,
  shortDay,
  timeSlots,
  toMinutes,
  WEEKDAY_INITIALS,
  type WhenValue,
} from '@/lib/date-picker';
import { parseCapture } from '@/lib/capture-parser';
import { firstOnOrAfter, isPlain, nthLabel, nthOccurrence, nthOf, type RepeatDraft, sameDraft, weekdayOf, WEEKDAY_SHORT } from '@/lib/recurrence';
import { MAX_REMINDERS, parseReminderText, type Reminder, reminderLabel, reminderPresets, sameReminder } from '@/lib/reminders';
import { formatDuration, localDay } from '@/lib/tasks';
import { webOnly } from '@/lib/web-style';

type Page = 'main' | 'time' | 'reminder' | 'repeat' | 'custom' | 'startDay' | 'endDay' | 'startTime' | 'endTime';

/**
 * TickTick's date picker, as a sheet (a dialog on wide screens). The Date tab: quick days, a month
 * calendar, then Time, Reminder and Repeat rows that open their own lists. The Duration tab: a
 * start and an end (all day, or with times), saved as a due time and length, or a start and due
 * date over several days. Nothing changes until OK; Clear removes the date and all that hangs on
 * it. Opened fresh each time from `value`.
 */
export function DatePicker(props: {
  visible: boolean;
  onClose: () => void;
  value: WhenValue;
  onDone: (value: WhenValue) => void;
  now: Date;
  /** Shown under the rows (e.g. the task's postpone history). */
  footnote?: ReactNode;
}) {
  return props.visible ? <PickerSheet {...props} /> : null;
}

function PickerSheet({ onClose, value, onDone, now, footnote }: Parameters<typeof DatePicker>[0]) {
  const theme = useTheme();
  const today = localDay(now);
  const [draft, setDraft] = useState<WhenValue>(value);
  const [tab, setTab] = useState<'date' | 'duration'>(value.durationMinutes || (value.startDate && value.dueDate && value.startDate < value.dueDate) ? 'duration' : 'date');
  const [page, setPage] = useState<Page>('main');
  const [range, setRange] = useState<Range>(() => rangeOf(value, today, now));
  const day = draft.dueDate ?? today;

  const set = (patch: Partial<WhenValue>) => setDraft((was) => ({ ...was, ...patch }));
  const setSpan = (next: Range) => {
    setRange(next);
    setDraft((was) => ({ ...was, ...fromRange(next) }));
  };
  /** A due day picked on the Date tab: a start after it no longer holds. */
  const pickDay = (next: string) =>
    setDraft((was) => ({ ...was, dueDate: next, ...(was.startDate && was.startDate > next ? { startDate: null, startTime: null } : {}) }));
  /** A reminder or repeat needs a day: today when none is picked yet. */
  const ensureDay = (patch: Partial<WhenValue>) => setDraft((was) => ({ ...was, dueDate: was.dueDate ?? today, ...patch }));

  const back = () => setPage('main');
  const footer =
    page === 'main' ? (
      <View style={styles.footerRow}>
        <Button label="Clear" variant="ghost" onPress={() => onDone(EMPTY_WHEN)} />
        <View style={styles.flex} />
        <Button label="OK" icon="check" variant="primary" onPress={() => onDone(draft)} />
      </View>
    ) : (
      <Button label="Done" icon="check" variant="primary" fullWidth onPress={back} />
    );

  return (
    <Sheet visible onClose={onClose} footer={footer} anchored width={360}>
      {page === 'main' ? (
        <>
          <Segmented
            segments={[
              { value: 'date', label: 'Date', icon: 'calendar' },
              { value: 'duration', label: 'Duration', icon: 'timer' },
            ]}
            value={tab}
            onChange={(next) => {
              if (next === 'duration') setRange(rangeOf(draft, today, now));
              setTab(next);
            }}
            accessibilityLabel="Date or duration"
            fit
          />
          {tab === 'date' ? (
            <>
              <QuickDays today={today} selected={draft.dueDate} onPick={pickDay} />
              <MonthCalendar selected={draft.dueDate} rangeStart={draft.startDate} today={today} onPick={pickDay} />
              <View style={[styles.rows, { borderTopColor: theme.border }]}>
                <Row
                  icon="clock"
                  label="Time"
                  value={draft.dueTime ? `${draft.dueTime}${draft.durationMinutes ? `–${fromMinutes(toMinutes(draft.dueTime) + draft.durationMinutes)}` : ''}` : 'None'}
                  onPress={() => setPage('time')}
                  onClear={draft.dueTime ? () => set({ dueTime: null, durationMinutes: null }) : undefined}
                />
                <Row
                  icon="bell"
                  label="Reminder"
                  value={draft.reminders.length ? draft.reminders.map((r) => reminderLabel(r, !!draft.dueTime)).join(', ') : 'None'}
                  onPress={() => setPage('reminder')}
                  onClear={draft.reminders.length ? () => set({ reminders: [] }) : undefined}
                />
                <Row
                  icon="repeat"
                  label="Repeat"
                  value={repeatLabel(draft.repeat, draft.repeatFrom, day)}
                  onPress={() => setPage('repeat')}
                  onClear={draft.repeat ? () => set({ repeat: null, repeatFrom: 'due' }) : undefined}
                />
              </View>
            </>
          ) : (
            <DurationTab
              range={range}
              onChange={setSpan}
              today={today}
              onPage={setPage}
              reminderValue={draft.reminders.length ? draft.reminders.map((r) => reminderLabel(r, !range.allDay)).join(', ') : 'None'}
              repeatValue={repeatLabel(draft.repeat, draft.repeatFrom, day)}
            />
          )}
          {footnote}
        </>
      ) : page === 'time' ? (
        <TimePage
          title="Time"
          onBack={back}
          value={draft.dueTime}
          allowNone
          onPick={(time) => (time ? ensureDay({ dueTime: time }) : set({ dueTime: null, durationMinutes: null }))}
        />
      ) : page === 'startTime' || page === 'endTime' ? (
        <TimePage
          title={page === 'startTime' ? 'Starts at' : 'Ends at'}
          onBack={back}
          value={page === 'startTime' ? range.startTime : range.endTime}
          onPick={(time) => {
            if (!time) return;
            if (page === 'startTime') {
              // The span keeps its length when its start moves.
              const length = toMinutes(range.endTime) - toMinutes(range.startTime);
              const sameDay = range.startDate === range.endDate;
              setSpan({ ...range, allDay: false, startTime: time, ...(sameDay && length > 0 ? { endTime: fromMinutes(Math.min(1439, toMinutes(time) + length)) } : {}) });
            } else setSpan({ ...range, allDay: false, endTime: time });
          }}
        />
      ) : page === 'startDay' || page === 'endDay' ? (
        <>
          <PageHead title={page === 'startDay' ? 'Starts on' : 'Ends on'} onBack={back} />
          <MonthCalendar
            selected={page === 'startDay' ? range.startDate : range.endDate}
            rangeStart={page === 'endDay' ? range.startDate : null}
            today={today}
            onPick={(picked) => {
              if (page === 'startDay') {
                const gap = Math.max(0, Math.round((Date.parse(range.endDate) - Date.parse(range.startDate)) / 86_400_000));
                setSpan({ ...range, startDate: picked, endDate: addDays(picked, gap) });
              } else setSpan({ ...range, endDate: picked < range.startDate ? range.startDate : picked });
              back();
            }}
          />
        </>
      ) : page === 'reminder' ? (
        <ReminderPage
          onBack={back}
          reminders={draft.reminders}
          hasTime={tab === 'duration' ? !range.allDay : !!draft.dueTime}
          onChange={(reminders) => ensureDay({ reminders })}
        />
      ) : page === 'repeat' ? (
        <RepeatPage
          onBack={back}
          day={day}
          draft={draft.repeat}
          from={draft.repeatFrom}
          onCustom={() => setPage('custom')}
          onChange={(repeat, repeatFrom) => {
            const due = draft.dueDate ?? (repeat ? firstOnOrAfter({ ...repeat, start: today }, today) : null);
            set({ repeat, repeatFrom, dueDate: due });
          }}
        />
      ) : (
        <CustomRepeat
          onBack={() => setPage('repeat')}
          day={day}
          today={today}
          draft={draft.repeat ?? { freq: 'weekly', interval: 1, byDay: [weekdayOf(day)] }}
          from={draft.repeatFrom}
          onChange={(repeat, repeatFrom) => ensureDay({ repeat, repeatFrom })}
        />
      )}
    </Sheet>
  );
}

// --- Pieces ---------------------------------------------------------------------------------------

function PageHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <View style={styles.pageHead}>
      <IconButton icon="chevronLeft" size="sm" accessibilityLabel="Back" onPress={onBack} />
      <ThemedText type="headline" role="heading" aria-level={2}>
        {title}
      </ThemedText>
    </View>
  );
}

function QuickDays({ today, selected, onPick }: { today: string; selected: string | null; onPick: (day: string) => void }) {
  const theme = useTheme();
  const days = quickDays(today);
  const items: { key: keyof typeof days; label: string; icon: IconName }[] = [
    { key: 'today', label: 'Today', icon: 'sun' },
    { key: 'tomorrow', label: 'Tomorrow', icon: 'sunrise' },
    { key: 'nextWeek', label: 'Next week', icon: 'calendar' },
    { key: 'nextMonth', label: 'Next month', icon: 'redo' },
  ];
  return (
    <View style={styles.quick} role="group" aria-label="Quick dates">
      {items.map((item) => {
        const on = selected === days[item.key];
        return (
          <Pressable
            key={item.key}
            role="button"
            aria-pressed={on}
            accessibilityLabel={`${item.label}, ${shortDay(days[item.key], today)}`}
            onPress={() => onPick(days[item.key])}
            style={(state) => [
              styles.quickItem,
              { backgroundColor: on ? theme.accentSoft : (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent' },
              webOnly<ViewStyle>({ cursor: 'pointer' }),
            ]}>
            <Icon name={item.icon} size={20} color={on ? theme.accent : theme.textSecondary} />
            <ThemedText type="caption" style={{ color: on ? theme.accent : theme.textSecondary }}>
              {item.label}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A month of days to pick from, Monday first; the days from `rangeStart` to the picked one are tinted. */
export function MonthCalendar({ selected, rangeStart, today, onPick }: { selected: string | null; rangeStart: string | null; today: string; onPick: (day: string) => void }) {
  const theme = useTheme();
  const [month, setMonth] = useState(() => monthOf(selected ?? today));
  const grid = monthGrid(month.year, month.month0);
  const inRange = (d: string) => rangeStart !== null && selected !== null && rangeStart < selected && d >= rangeStart && d <= selected;
  return (
    <View style={styles.calendar}>
      <View style={styles.monthHead}>
        <ThemedText type="smallBold" style={styles.flex}>
          {monthTitle(month.year, month.month0)}
        </ThemedText>
        {month.year !== monthOf(today).year || month.month0 !== monthOf(today).month0 ? (
          <Button label="Today" size="sm" variant="ghost" onPress={() => setMonth(monthOf(today))} />
        ) : null}
        <IconButton icon="chevronLeft" size="sm" accessibilityLabel="Previous month" onPress={() => setMonth(shiftMonth(month.year, month.month0, -1))} />
        <IconButton icon="chevronRight" size="sm" accessibilityLabel="Next month" onPress={() => setMonth(shiftMonth(month.year, month.month0, 1))} />
      </View>
      <View style={styles.week}>
        {WEEKDAY_INITIALS.map((d, i) => (
          <ThemedText key={i} type="caption" themeColor="textTertiary" style={styles.weekday}>
            {d}
          </ThemedText>
        ))}
      </View>
      {grid.map((week) => (
        <View key={week[0]} style={styles.week}>
          {week.map((d) => {
            const inMonth = monthOf(d).month0 === month.month0;
            const on = d === selected;
            const isToday = d === today;
            return (
              <Pressable
                key={d}
                role="button"
                aria-pressed={on}
                accessibilityLabel={shortDay(d, today)}
                onPress={() => onPick(d)}
                style={[styles.dayCell, inRange(d) && !on ? { backgroundColor: theme.accentSoft } : null, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
                <View style={[styles.dayDot, on ? { backgroundColor: theme.accent } : isToday ? { borderWidth: 1.5, borderColor: theme.accent } : null]}>
                  <ThemedText
                    type={isToday || on ? 'smallBold' : 'small'}
                    style={{ color: on ? theme.onAccent : isToday ? theme.accent : inMonth ? theme.text : theme.textTertiary }}>
                    {Number(d.slice(8))}
                  </ThemedText>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function Row({ icon, label, value, onPress, onClear }: { icon: IconName; label: string; value: string; onPress: () => void; onClear?: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      accessibilityLabel={`${label}: ${value}. Change`}
      onPress={onPress}
      style={(state) => [
        styles.row,
        (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
        webOnly<ViewStyle>({ cursor: 'pointer' }),
      ]}>
      <Icon name={icon} size={18} color={theme.textSecondary} />
      <ThemedText type="small" style={styles.rowLabel}>
        {label}
      </ThemedText>
      <ThemedText type="small" numberOfLines={1} style={[styles.rowValue, { color: value === 'None' ? theme.textTertiary : theme.accent }]}>
        {value}
      </ThemedText>
      {onClear ? <IconButton icon="x" size="sm" accessibilityLabel={`Remove ${label.toLowerCase()}`} onPress={onClear} /> : <Icon name="chevronRight" size={16} color={theme.textTertiary} />}
    </Pressable>
  );
}

function DurationTab({
  range,
  onChange,
  today,
  onPage,
  reminderValue,
  repeatValue,
}: {
  range: Range;
  onChange: (range: Range) => void;
  today: string;
  onPage: (page: Page) => void;
  reminderValue: string;
  repeatValue: string;
}) {
  const theme = useTheme();
  const sameDay = range.startDate === range.endDate;
  const length = sameDay && !range.allDay ? toMinutes(range.endTime) - toMinutes(range.startTime) : 0;
  const days = Math.round((Date.parse(range.endDate) - Date.parse(range.startDate)) / 86_400_000) + 1;
  const endPart = (label: string, dayPage: Page, timePage: Page, dayValue: string, timeValue: string) => (
    <View style={styles.spanRow}>
      <ThemedText type="small" style={styles.rowLabel}>
        {label}
      </ThemedText>
      <Button label={shortDay(dayValue, today)} size="sm" variant="secondary" onPress={() => onPage(dayPage)} />
      {range.allDay ? null : <Button label={timeValue} size="sm" variant="secondary" onPress={() => onPage(timePage)} />}
    </View>
  );
  return (
    <View style={styles.duration}>
      <Pressable
        role="switch"
        aria-checked={range.allDay}
        onPress={() => onChange({ ...range, allDay: !range.allDay })}
        style={[styles.row, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
        <Icon name="sun" size={18} color={theme.textSecondary} />
        <ThemedText type="small" style={styles.flex}>
          All day
        </ThemedText>
        <View style={[styles.switch, { backgroundColor: range.allDay ? theme.accent : theme.backgroundSelected }]}>
          <View style={[styles.knob, { backgroundColor: theme.backgroundElement, alignSelf: range.allDay ? 'flex-end' : 'flex-start' }]} />
        </View>
      </Pressable>
      {endPart('Start', 'startDay', 'startTime', range.startDate, range.startTime)}
      {endPart('End', 'endDay', 'endTime', range.endDate, range.endTime)}
      <ThemedText type="caption" themeColor={length < 0 ? 'danger' : 'textSecondary'}>
        {range.allDay
          ? days > 1
            ? `${days} days`
            : 'All day'
          : sameDay
            ? length > 0
              ? `Takes ${formatDuration(length)}`
              : 'The end is before the start: no length is saved'
            : `Over ${days} days`}
      </ThemedText>
      <View style={[styles.rows, { borderTopColor: theme.border }]}>
        <Row icon="bell" label="Reminder" value={reminderValue} onPress={() => onPage('reminder')} />
        <Row icon="repeat" label="Repeat" value={repeatValue} onPress={() => onPage('repeat')} />
      </View>
    </View>
  );
}

const QUICK_TIMES = ['09:00', '12:00', '15:00', '18:00', '20:00'];

function TimePage({ title, onBack, value, onPick, allowNone = false }: { title: string; onBack: () => void; value: string | null; onPick: (time: string | null) => void; allowNone?: boolean }) {
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const parsed = typed.trim() ? parseTime(typed) : null;
  return (
    <>
      <PageHead title={title} onBack={onBack} />
      <View style={styles.chips}>
        {allowNone ? <Chip label="No time" on={value === null} onPress={() => onPick(null)} /> : null}
        {QUICK_TIMES.map((t) => (
          <Chip key={t} label={t} on={value === t} onPress={() => onPick(t)} />
        ))}
      </View>
      <View style={styles.typed}>
        <ThemedTextInput
          value={typed}
          onChangeText={setTyped}
          placeholder="Type a time — e.g. 7:45 or 3pm"
          accessibilityLabel="Type a time"
          onSubmitEditing={() => parsed && (onPick(parsed), setTyped(''))}
          style={styles.flex}
        />
        <Button label="Set" size="sm" variant="secondary" disabled={!parsed} onPress={() => parsed && (onPick(parsed), setTyped(''))} />
      </View>
      {typed.trim() && !parsed ? (
        <ThemedText type="caption" themeColor="danger">
          A time like 7:45, 15:30 or 3pm
        </ThemedText>
      ) : null}
      <ScrollView style={[styles.slots, { borderColor: theme.border }]} nestedScrollEnabled>
        {timeSlots().map((t) => (
          <Pressable
            key={t}
            role="radio"
            aria-checked={value === t}
            onPress={() => onPick(t)}
            style={(state) => [
              styles.slot,
              value === t ? { backgroundColor: theme.accentSoft } : (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
              webOnly<ViewStyle>({ cursor: 'pointer' }),
            ]}>
            <ThemedText type={value === t ? 'smallBold' : 'small'} style={value === t ? { color: theme.accent } : null}>
              {t}
            </ThemedText>
            {value === t ? <Icon name="check" size={16} color={theme.accent} /> : null}
          </Pressable>
        ))}
      </ScrollView>
    </>
  );
}

function Chip({ label, on, onPress, disabled = false }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      role="radio"
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.chip,
        { backgroundColor: on ? theme.accent : theme.backgroundElement, borderColor: on ? theme.accent : theme.border, opacity: disabled ? 0.45 : 1 },
        webOnly<ViewStyle>({ cursor: disabled ? 'default' : 'pointer' }),
      ]}>
      <ThemedText type="smallBold" style={{ color: on ? theme.onAccent : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

function CheckRow({ label, on, onPress, disabled = false, hint }: { label: string; on: boolean; onPress: () => void; disabled?: boolean; hint?: string }) {
  const theme = useTheme();
  return (
    <Pressable
      role="checkbox"
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.row,
        { opacity: disabled ? 0.45 : 1 },
        (state as { hovered?: boolean }).hovered ? { backgroundColor: theme.backgroundSelected } : null,
        webOnly<ViewStyle>({ cursor: disabled ? 'default' : 'pointer' }),
      ]}>
      <View style={styles.flex}>
        <ThemedText type="small" style={on ? { color: theme.accent } : null}>
          {label}
        </ThemedText>
        {hint ? (
          <ThemedText type="caption" themeColor="textSecondary">
            {hint}
          </ThemedText>
        ) : null}
      </View>
      {on ? <Icon name="check" size={18} color={theme.accent} /> : null}
    </Pressable>
  );
}

function ReminderPage({ onBack, reminders, hasTime, onChange }: { onBack: () => void; reminders: Reminder[]; hasTime: boolean; onChange: (reminders: Reminder[]) => void }) {
  const [typed, setTyped] = useState('');
  const parsed = typed.trim() ? parseReminderText(typed) : null;
  const full = reminders.length >= MAX_REMINDERS;
  const toggle = (r: Reminder) =>
    onChange(reminders.some((x) => sameReminder(x, r)) ? reminders.filter((x) => !sameReminder(x, r)) : full ? reminders : [...reminders, r]);
  const presets = reminderPresets(hasTime);
  const extra = reminders.filter((r) => !presets.some((p) => sameReminder(p, r)));
  return (
    <>
      <PageHead title="Reminder" onBack={onBack} />
      <CheckRow label="None" on={reminders.length === 0} onPress={() => onChange([])} />
      {[...presets, ...extra].map((r) => {
        const on = reminders.some((x) => sameReminder(x, r));
        return <CheckRow key={JSON.stringify(r)} label={reminderLabel(r, hasTime)} on={on} disabled={!on && full} onPress={() => toggle(r)} />;
      })}
      <View style={styles.typed}>
        <ThemedTextInput
          value={typed}
          onChangeText={setTyped}
          placeholder="Own time — e.g. 7:30 or 2 days before 18:00"
          accessibilityLabel="Own reminder time"
          onSubmitEditing={() => parsed && (toggle(parsed), setTyped(''))}
          style={styles.flex}
        />
        <Button label="Add" size="sm" variant="secondary" disabled={!parsed || full} onPress={() => parsed && (toggle(parsed), setTyped(''))} />
      </View>
      <ThemedText type="caption" themeColor="textSecondary">
        Up to {MAX_REMINDERS} reminders. They need a date: today is set when there is none.
      </ThemedText>
    </>
  );
}

function RepeatPage({
  onBack,
  day,
  draft,
  from,
  onChange,
  onCustom,
}: {
  onBack: () => void;
  day: string;
  draft: RepeatDraft | null;
  from: 'due' | 'completion';
  onChange: (draft: RepeatDraft | null, from: 'due' | 'completion') => void;
  onCustom: () => void;
}) {
  const presets = repeatPresets(day);
  const matched = draft ? presets.find((p) => sameDraft(p.draft, { ...draft, until: undefined })) : undefined;
  return (
    <>
      <PageHead title="Repeat" onBack={onBack} />
      <CheckRow label="None" on={draft === null} onPress={() => onChange(null, 'due')} />
      {presets.map((p) => (
        <CheckRow
          key={p.key}
          label={p.label}
          on={matched?.key === p.key}
          onPress={() => onChange(draft?.until ? { ...p.draft, until: draft.until } : p.draft, isPlain({ ...p.draft, start: day }) ? from : 'due')}
        />
      ))}
      <CheckRow label="Custom…" hint={draft && !matched ? repeatLabel(draft, from, day) : 'Every few days, weeks or months; on set weekdays; an end'} on={!!draft && !matched} onPress={onCustom} />
      {draft && isPlain({ ...draft, start: day }) ? (
        <View style={styles.block}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            Repeat from
          </ThemedText>
          <Segmented
            segments={[
              { value: 'due', label: 'Due date' },
              { value: 'completion', label: 'Completion' },
            ]}
            value={from}
            onChange={(next) => onChange(draft, next)}
            accessibilityLabel="Repeat from"
            fit
          />
        </View>
      ) : null}
    </>
  );
}

const UNITS = [
  { value: 'daily', label: 'Day' },
  { value: 'weekly', label: 'Week' },
  { value: 'monthly', label: 'Month' },
  { value: 'yearly', label: 'Year' },
] as const;

/** TickTick's custom repeat: every N units, on weekdays or a month day / nth weekday, until a day or a number of times. */
function CustomRepeat({
  onBack,
  day,
  today,
  draft,
  from,
  onChange,
}: {
  onBack: () => void;
  day: string;
  today: string;
  draft: RepeatDraft;
  from: 'due' | 'completion';
  onChange: (draft: RepeatDraft, from: 'due' | 'completion') => void;
}) {
  const theme = useTheme();
  const [intervalText, setIntervalText] = useState(String(draft.interval));
  const [ends, setEnds] = useState<'never' | 'on' | 'after'>(draft.until ? 'on' : 'never');
  const [untilText, setUntilText] = useState('');
  const [countText, setCountText] = useState('');
  const nth = nthOf(day);
  const change = (next: RepeatDraft) => onChange(next, isPlain({ ...next, start: day }) ? from : 'due');
  const setUnit = (freq: RepeatDraft['freq']) =>
    change({
      freq,
      interval: draft.interval,
      ...(freq === 'weekly' ? { byDay: [weekdayOf(day)] } : freq === 'monthly' ? { byMonthDay: Number(day.slice(8)) } : {}),
      ...(draft.until ? { until: draft.until } : {}),
    });
  const toggleDay = (d: number) => {
    const days = draft.byDay ?? [];
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b);
    if (next.length > 0) change({ ...draft, byDay: next });
  };
  const untilDay = untilText.trim() ? parseCapture(untilText, new Date(`${today}T12:00:00`), ['time', 'priority']).dueDate : null;
  const count = /^\d{1,3}$/.test(countText.trim()) ? Number(countText.trim()) : null;
  const unitWord = UNITS.find((u) => u.value === draft.freq)?.label.toLowerCase() ?? 'week';

  return (
    <>
      <PageHead title="Custom repeat" onBack={onBack} />
      <View style={styles.block}>
        <View style={styles.spanRow}>
          <ThemedText type="small">Every</ThemedText>
          <ThemedTextInput
            value={intervalText}
            onChangeText={(text) => {
              setIntervalText(text);
              const n = Number(text);
              if (/^\d{1,3}$/.test(text) && n >= 1) change({ ...draft, interval: n });
            }}
            keyboardType="number-pad"
            accessibilityLabel="Every how many"
            style={styles.number}
          />
          <ThemedText type="small">{draft.interval === 1 ? unitWord : `${unitWord}s`}</ThemedText>
        </View>
        <Segmented segments={UNITS.map((u) => ({ value: u.value, label: u.label }))} value={draft.freq} onChange={setUnit} accessibilityLabel="Repeat unit" fit />
      </View>

      {draft.freq === 'weekly' ? (
        <View style={styles.block}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            On
          </ThemedText>
          <View style={styles.weekdays}>
            {WEEKDAY_SHORT.map((label, i) => {
              const on = (draft.byDay ?? []).includes(i + 1);
              return (
                <Pressable
                  key={label}
                  role="checkbox"
                  aria-checked={on}
                  accessibilityLabel={label}
                  onPress={() => toggleDay(i + 1)}
                  style={[styles.weekdayPick, { backgroundColor: on ? theme.accent : theme.backgroundSelected }, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
                  <ThemedText type="smallBold" style={{ color: on ? theme.onAccent : theme.text }}>
                    {WEEKDAY_INITIALS[i]}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {draft.freq === 'monthly' ? (
        <View style={styles.block}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            On
          </ThemedText>
          <CheckRow label={`Day ${Number(day.slice(8))}`} on={!draft.byNth && draft.byMonthDay !== -1} onPress={() => change({ freq: 'monthly', interval: draft.interval, byMonthDay: Number(day.slice(8)), until: draft.until })} />
          <CheckRow label="The last day" on={draft.byMonthDay === -1} onPress={() => change({ freq: 'monthly', interval: draft.interval, byMonthDay: -1, until: draft.until })} />
          <CheckRow
            label={`The ${nthLabel(nth.n)} ${WEEKDAY_SHORT[nth.day - 1]}`}
            on={!!draft.byNth && draft.byNth.n === nth.n}
            onPress={() => change({ freq: 'monthly', interval: draft.interval, byNth: nth, until: draft.until })}
          />
          {nth.n === 4 && nthOf(day, true).n === -1 ? (
            <CheckRow
              label={`The last ${WEEKDAY_SHORT[nth.day - 1]}`}
              on={draft.byNth?.n === -1}
              onPress={() => change({ freq: 'monthly', interval: draft.interval, byNth: { n: -1, day: nth.day }, until: draft.until })}
            />
          ) : null}
        </View>
      ) : null}

      <View style={styles.block}>
        <ThemedText type="smallBold" themeColor="textSecondary">
          Ends
        </ThemedText>
        <Segmented
          segments={[
            { value: 'never', label: 'Never' },
            { value: 'on', label: 'On a date' },
            { value: 'after', label: 'After' },
          ]}
          value={ends}
          onChange={(next) => {
            setEnds(next);
            if (next === 'never') change({ ...draft, until: undefined });
          }}
          accessibilityLabel="Ends"
          fit
        />
        {ends === 'on' ? (
          <View style={styles.typed}>
            <ThemedTextInput value={untilText} onChangeText={setUntilText} placeholder={draft.until ? shortDay(draft.until, today) : 'e.g. 31 mar, in 6 months'} accessibilityLabel="Ends on" style={styles.flex} />
            <Button label="Set" size="sm" variant="secondary" disabled={!untilDay || untilDay < day} onPress={() => untilDay && change({ ...draft, until: untilDay })} />
          </View>
        ) : null}
        {ends === 'after' ? (
          <View style={styles.typed}>
            <ThemedTextInput value={countText} onChangeText={setCountText} placeholder="Number of times" keyboardType="number-pad" accessibilityLabel="Ends after how many times" style={styles.flex} />
            <Button
              label="Set"
              size="sm"
              variant="secondary"
              disabled={!count}
              onPress={() => {
                const last = count ? nthOccurrence({ ...draft, start: day }, count) : null;
                if (last) change({ ...draft, until: last });
              }}
            />
          </View>
        ) : null}
        <ThemedText type="caption" themeColor="textSecondary">
          {repeatLabel(draft, from, day)}
        </ThemedText>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  pageHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginLeft: -Spacing.two,
  },
  quick: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.one,
  },
  quickItem: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
  },
  calendar: {
    gap: 2,
  },
  monthHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingLeft: Spacing.one,
  },
  week: {
    flexDirection: 'row',
  },
  weekday: {
    flex: 1,
    textAlign: 'center',
    paddingVertical: 4,
  },
  dayCell: {
    flex: 1,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayDot: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rows: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.one,
    marginHorizontal: -Spacing.two,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 44,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.md,
  },
  rowLabel: {
    width: 76,
  },
  rowValue: {
    flex: 1,
    textAlign: 'right',
  },
  duration: {
    gap: Spacing.two,
  },
  spanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  switch: {
    width: 42,
    height: 24,
    borderRadius: 12,
    padding: 3,
    justifyContent: 'center',
  },
  knob: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    height: 34,
    paddingHorizontal: Spacing.three - 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  slots: {
    maxHeight: 240,
    borderWidth: 1,
    borderRadius: Radius.md,
  },
  slot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 40,
    paddingHorizontal: Spacing.three,
  },
  block: {
    gap: Spacing.two,
  },
  number: {
    width: 64,
    textAlign: 'center',
  },
  weekdays: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  weekdayPick: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
