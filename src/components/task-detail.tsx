import { router } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { AiMark, AiSuggestions } from '@/components/ai-suggestions';
import { Button, IconButton } from '@/components/button';
import { CheckCircle } from '@/components/check-circle';
import { Choice } from '@/components/choice';
import { type DateDraft, resolveDate } from '@/components/date-fields';
import { DatePicker } from '@/components/date-picker';
import { FlatFieldGroups } from '@/components/field-group';
import { Icon, type IconName } from '@/components/icon';
import { NoteHistory } from '@/components/note-history';
import { PhotoReadingState } from '@/components/photo-reading';
import { Pill } from '@/components/pill';
import { PostponeHistory } from '@/components/postpone-history';
import { ReadyBy } from '@/components/ready-by';
import { BackButton } from '@/components/screen-header';
import { EmptyState } from '@/components/section-header';
import { type MenuItem, MenuRows, MenuSheet, Sheet } from '@/components/sheet';
import { StuckDecisions } from '@/components/stuck-decisions';
import { TagChip } from '@/components/tag-chip';
import { TaskAttachments } from '@/components/task-attachments';
import { TaskBreakdown } from '@/components/task-breakdown';
import { TaskChecklist } from '@/components/task-checklist';
import { TaskEstimate } from '@/components/task-estimate';
import { TaskNotes } from '@/components/task-notes';
import { ResearchChoice, TaskResearch } from '@/components/task-research';
import { TaskSource } from '@/components/task-source';
import { TaskSubtasks } from '@/components/task-subtasks';
import { TaskTimer } from '@/components/task-timer';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { showActions, showUndo } from '@/components/undo-toast';
import { type WaitingDraft, WaitingField } from '@/components/waiting-field';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useAttachments } from '@/hooks/use-attachments';
import { useCompleteTask } from '@/hooks/use-complete-task';
import { useResearch } from '@/hooks/use-research';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { aiFieldsOf } from '@/lib/ai-changes';
import { parseCapture } from '@/lib/capture-parser';
import { OFFLINE_TEXT } from '@/lib/chat';
import { copyText } from '@/lib/copy-text';
import { type WhenValue, whenLabel } from '@/lib/date-picker';
import { duplicateRows } from '@/lib/duplicate';
import { displayName, iconFor } from '@/lib/list-icons';
import { liveListId, liveListIds, listTree } from '@/lib/lists';
import { isStuck, statsByTask } from '@/lib/postponements';
import { QUADRANT_LABEL, quadrantOf } from '@/lib/priority';
import { isActive, projectChoices, projectOf } from '@/lib/projects';
import { draftOf, formatRepeat, isPlain, parseRepeat, type RepeatDraft, type RepeatFrom, sameDraft, withStart } from '@/lib/recurrence';
import { type Reminder, sameReminder } from '@/lib/reminders';
import { researchSuggested } from '@/lib/research';
import { liveTags, matchTag } from '@/lib/tags';
import { randomUuid } from '@/lib/uuid';
import { formatDay, formatDuration, liveParent, localDay, type PendingTask, type TaskFields, taskEntity, waitingName } from '@/lib/tasks';
import { defaultFollowUp, knownPeople } from '@/lib/waiting';
import { webOnly } from '@/lib/web-style';


const DURATIONS = [15, 30, 60, 90];

/**
 * A task's page (TickTick's task detail): on its own route on phones, or in the pane beside the
 * list on wide screens. `onClose` leaves it (back, delete); `onOpen` opens another task (its
 * parent, the task a merge kept).
 */
export function TaskDetail({
  id,
  focusTimeSpent = false,
  breakdown = false,
  onClose,
  onOpen,
  embedded = false,
}: {
  id: string;
  focusTimeSpent?: boolean;
  /** Opened from a stuck prompt's "Break down" (S-21): the breakdown starts open, once. */
  breakdown?: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  embedded?: boolean;
}) {
  const { tasks, loaded } = useTasks();
  const task = tasks.find((t) => t.id === id && !t.deletedAt);
  // Bumped after "Sort with AI" so the form starts again from the sorted task.
  const [version, setVersion] = useState(0);
  // A later reload of the form (a decision, Sort with AI) must not open the breakdown again.
  const [breakdownOnOpen, setBreakdownOnOpen] = useState(breakdown);
  if (!loaded) return null;
  if (!task) {
    return (
      <View style={styles.missing}>
        <View style={styles.bar}>{embedded ? <IconButton icon="x" variant="outline" accessibilityLabel="Close" onPress={onClose} /> : <BackButton onPress={onClose} />}</View>
        <EmptyState icon="search" title="Task not found" hint="It may have been deleted on another device." />
      </View>
    );
  }
  return (
    <TaskEditor
      key={`${task.id}:${version}`}
      task={task}
      focusTimeSpent={focusTimeSpent}
      openBreakdown={breakdownOnOpen}
      onSorted={() => {
        setBreakdownOnOpen(false);
        setVersion((v) => v + 1);
      }}
      onClose={onClose}
      onOpen={onOpen}
      embedded={embedded}
    />
  );
}

/** A field's label, with the AI's mark when the AI set it. */
function Label({ children, right }: { children: string; right?: ReactNode }) {
  return (
    <View style={styles.labelRow}>
      <ThemedText type="smallBold" themeColor="textSecondary">
        {children}
      </ThemedText>
      {right}
    </View>
  );
}

/** Keywords as the owner types them: separated by commas. */
function parseKeywords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const k = raw.trim();
    if (k && !seen.has(k.toLowerCase())) {
      seen.add(k.toLowerCase());
      out.push(k);
    }
  }
  return out;
}

type SheetName = 'date' | 'priority' | 'list' | 'tags' | 'waiting' | 'time' | 'project' | 'keywords' | 'postponed' | 'more';

/** The owner's priority, TickTick-style, on the Eisenhower model (PRD FR-011): what each choice marks. */
const PRIORITY_CHOICES: { key: string; label: string; hint: string; quadrant: 1 | 2 | 3 | 4 | null; important: boolean | null; urgent: boolean | null }[] = [
  { key: 'q1', label: 'Urgent and important', hint: 'High — do first', quadrant: 1, important: true, urgent: true },
  { key: 'q2', label: 'Important', hint: 'Medium — turns urgent as the due date nears', quadrant: 2, important: true, urgent: null },
  { key: 'q3', label: 'Urgent, not important', hint: 'Quick, or hand it off', quadrant: 3, important: false, urgent: true },
  { key: 'q4', label: 'Not important', hint: 'Low — later, or drop it', quadrant: 4, important: false, urgent: null },
  { key: 'none', label: 'Not set', hint: 'Kairos decides from the list, project and due date', quadrant: null, important: null, urgent: null },
];

function priorityKey(important: boolean | null, urgent: boolean | null): string | null {
  if (important === null && urgent === null) return 'none';
  if (important === true) return urgent === true ? 'q1' : 'q2';
  if (important === false) return urgent === true ? 'q3' : 'q4';
  return null;
}

/**
 * The task page, like TickTick's: the checkbox, the date (with reminder and repeat) and the
 * priority flag on one line, the title, notes, checklist, subtasks and tags. Everything else —
 * waiting for, time and estimates, project, keywords, research, AI breakdown, attachments,
 * delete — is in the ⋯ menu, and shows on the page only once it has a value. Edits save by
 * themselves, sending only the fields the owner changed (so an edit synced in from another
 * device or the AI is not reverted). Dates are set in their own sheet and saved once on Done,
 * so a half-typed date never counts as a postponement.
 */
function TaskEditor({
  task,
  focusTimeSpent,
  openBreakdown,
  onSorted,
  onClose,
  onOpen,
  embedded,
}: {
  task: PendingTask;
  focusTimeSpent: boolean;
  openBreakdown: boolean;
  onSorted: () => void;
  onClose: () => void;
  onOpen: (id: string) => void;
  embedded: boolean;
}) {
  const theme = useTheme();
  const { update, remove, restore, folders, lists, tasks, tags, createTag, taskById, aiChanges, sortWithAi, projects, postponements, syncState, importRows } =
    useTasks();
  const completeTask = useCompleteTask();
  const { attachments, queued } = useAttachments(task.id);
  // S-21: the AI breakdown, open on request (or from a stuck prompt elsewhere).
  const [breakingDown, setBreakingDown] = useState(openBreakdown && !task.completedAt && syncState !== 'offline');
  // S-28: research runs on this task, read from the server while the screen is open.
  const research = useResearch(task.id);
  const aiFields = aiFieldsOf(task, aiChanges);
  const parent = liveParent(task, taskById);
  const now = new Date();
  const tree = listTree(folders, lists, tasks);
  const currentList = liveListId(task, liveListIds(lists));
  const currentProject = projectOf(task, taskById, new Map(projects.map((p) => [p.id, p])));
  // What the form started from, moved on after each save. A save sends only fields the owner
  // changed from these, so an edit that syncs in from another device (or the AI) is not reverted.
  const [initial, setInitial] = useState(() => ({ task, listId: currentList, projectId: currentProject?.id ?? null }));

  const [title, setTitle] = useState(task.title);
  // The title box grows with its text (a multiline field does not on the web).
  const [titleHeight, setTitleHeight] = useState(30);
  const [notes, setNotes] = useState(task.notes ?? '');
  const [due, setDue] = useState<DateDraft>({ date: task.dueDate, phrase: '', time: task.dueTime ?? '' });
  const [start, setStart] = useState<DateDraft>({ date: task.startDate ?? null, phrase: '', time: task.startTime ?? '' });
  const [important, setImportant] = useState<boolean | null>(task.important ?? null);
  const [urgent, setUrgent] = useState<boolean | null>(task.urgent ?? null);
  const [durationText, setDurationText] = useState(task.durationMinutes ? String(task.durationMinutes) : '');
  const [listId, setListId] = useState<string | null>(currentList);
  const [projectId, setProjectId] = useState<string | null>(initial.projectId);
  // The whole stored set, so ids of tags not synced yet are kept when others are toggled.
  const [tagIds, setTagIds] = useState<string[]>(task.tagIds ?? []);
  const [newTag, setNewTag] = useState('');
  const [keywordsText, setKeywordsText] = useState((task.keywords ?? []).join(', '));
  const [reminders, setReminders] = useState<Reminder[]>(task.reminders ?? []);
  const [repeat, setRepeat] = useState<RepeatDraft | null>(() => draftOf(parseRepeat(task.repeatRule)));
  const [repeatFrom, setRepeatFrom] = useState<RepeatFrom>(task.repeatFrom ?? 'due');
  const [waiting, setWaiting] = useState<WaitingDraft>({ name: task.waitingFor ?? '', followUp: task.followUpOn ?? null, phrase: '' });
  const [error, setError] = useState<string | null>(null);
  const [sortNote, setSortNote] = useState<string | null>(null);
  const [sorting, setSorting] = useState(false);
  // Opened to type how long it took (focus=time): straight into the time sheet.
  const [sheet, setSheet] = useState<SheetName | null>(focusTimeSpent ? 'time' : null);
  // Parts of the page opened from the ⋯ menu before they have anything in them.
  const [shown, setShown] = useState<{ attachments?: boolean; research?: boolean }>({});

  /**
   * A field took a value from the AI log (accepted suggestion or undo): show it, and treat it as
   * the form's starting value, so it is neither "unsaved" nor sent again.
   */
  function takeAiValue(field: string, value: unknown) {
    const key = taskEntity.fieldToKey[field];
    if (key) setInitial((was) => ({ ...was, task: { ...was.task, [key]: value }, listId: field === 'list_id' ? ((value as string | null) ?? null) : was.listId }));
    switch (field) {
      case 'title':
        if (typeof value === 'string') setTitle(value);
        break;
      case 'list_id':
        setListId(typeof value === 'string' ? value : null);
        break;
      case 'tag_ids':
        setTagIds(Array.isArray(value) ? (value as string[]) : []);
        break;
      case 'important':
        setImportant(typeof value === 'boolean' ? value : null);
        break;
      case 'urgent':
        setUrgent(typeof value === 'boolean' ? value : null);
        break;
      case 'keywords':
        setKeywordsText(Array.isArray(value) ? value.join(', ') : '');
        break;
      case 'due_date':
        setDue((was) => ({ ...was, date: typeof value === 'string' ? value : null, phrase: '' }));
        break;
      // A meeting's "Waiting for Anna?" accepted (S-12).
      case 'waiting_for':
        setWaiting((was) => ({ ...was, name: typeof value === 'string' ? value : '', phrase: '' }));
        break;
      case 'follow_up_on':
        setWaiting((was) => ({ ...was, followUp: typeof value === 'string' ? value : null, phrase: '' }));
        break;
    }
  }

  /** "Use N" saved the learned estimate as the length: show it, as the form's starting value. */
  function takeEstimate(minutes: number) {
    setDurationText(String(minutes));
    setInitial((was) => ({ ...was, task: { ...was.task, durationMinutes: minutes } }));
  }

  const toggleTag = (id: string) =>
    setTagIds((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));

  /** Adds the tag the owner typed: an existing one with that name, or a new one (saved now). */
  async function addTag() {
    const name = newTag.trim().replace(/^#/, '');
    if (!name) return;
    try {
      const id = matchTag(name, tags)?.id ?? (await createTag(name));
      setTagIds((current) => (current.includes(id) ? current : [...current, id]));
      setNewTag('');
    } catch {
      setError("Couldn't save the tag on this device. Try again.");
    }
  }

  const choices = projectChoices(projects, initial.projectId);
  const dueResolved = resolveDate(due, now);
  const startResolved = resolveDate(start, now);
  // A task cannot be due before it starts: the due date moves to the start date on save.
  const dueMoves = startResolved.date !== null && dueResolved.date !== null && startResolved.date > dueResolved.date;
  const nextDue = dueMoves ? startResolved.date : dueResolved.date;
  const today = localDay(now);
  const followPhrase = waiting.phrase.trim() ? parseCapture(waiting.phrase, now, ['time', 'priority']).dueDate : null;
  const followPhraseInvalid = waiting.phrase.trim() !== '' && followPhrase === null;
  const durationTrimmed = durationText.trim();
  const duration = durationTrimmed === '' ? null : /^\d{1,4}$/.test(durationTrimmed) ? Number(durationTrimmed) : NaN;
  const durationInvalid = Number.isNaN(duration) || duration === 0;

  // The project picked here counts before saving; a subtask has its parent's.
  const picked = parent ? currentProject : projects.find((p) => p.id === projectId);
  const activeProject = picked && isActive(picked) ? picked : null;
  const priority = quadrantOf({ important, urgent, dueDate: nextDue, completedAt: task.completedAt, inActiveProject: activeProject !== null }, now);
  const urgentReason =
    priority.urgentReason === 'marked'
      ? 'marked urgent'
      : priority.urgentReason === 'overdue'
        ? 'overdue'
        : priority.urgentReason === 'due-soon' && nextDue
          ? `due ${formatDay(nextDue, null, now).toLowerCase()}`
          : null;
  const reason = [
    ...(urgentReason ? [urgentReason] : []),
    ...(priority.importantReason === 'project' && activeProject ? [`in project ${activeProject.name}`] : []),
  ].join(', ');

  /** The fields the owner changed from where the form started, or what stops saving them. */
  function collect(): { fields: TaskFields } | { error: string } {
    const nextTitle = title.trim();
    if (!nextTitle) return { error: 'A task needs a title.' };
    for (const [name, r] of [['due', dueResolved], ['start', startResolved]] as const) {
      if (r.phraseInvalid) return { error: `Couldn't understand the ${name} date.` };
      if (r.timeInvalid) return { error: `Couldn't understand the ${name} time.` };
    }
    if (durationInvalid) return { error: 'Duration is a number of minutes, e.g. 45.' };
    if (followPhraseInvalid) return { error: "Couldn't understand the follow-up date." };

    const fields: TaskFields = {};
    const was = initial.task;
    if (nextTitle !== was.title) fields.title = nextTitle;
    if (notes !== (was.notes ?? '')) fields.notes = notes;
    if (nextDue !== was.dueDate) fields.due_date = nextDue;
    const nextDueTime = nextDue ? dueResolved.time : null;
    if (nextDueTime !== was.dueTime) fields.due_time = nextDueTime;
    if (startResolved.date !== (was.startDate ?? null)) fields.start_date = startResolved.date;
    if (startResolved.time !== (was.startTime ?? null)) fields.start_time = startResolved.time;
    if (important !== (was.important ?? null)) fields.important = important;
    if (urgent !== (was.urgent ?? null)) fields.urgent = urgent;
    if (duration !== (was.durationMinutes ?? null)) fields.duration_minutes = duration;
    if (listId !== initial.listId) fields.list_id = listId;
    if (projectId !== initial.projectId) fields.project_id = projectId;
    const before = was.tagIds ?? [];
    if (tagIds.length !== before.length || tagIds.some((id) => !before.includes(id))) fields.tag_ids = tagIds;
    const nextKeywords = parseKeywords(keywordsText);
    if (nextKeywords.join('\u0000') !== (was.keywords ?? []).join('\u0000')) fields.keywords = nextKeywords;
    // Without a due date the server clears reminders itself.
    const wasReminders = was.reminders ?? [];
    if (nextDue && (reminders.length !== wasReminders.length || reminders.some((r, i) => !sameReminder(r, wasReminders[i])))) {
      fields.reminders = reminders;
    }
    // The repeat's anchor is the due date. It moves only when the owner changes the due date or
    // the repeat here (never on a plain save: a rolled-over copy keeps its series). Without a due
    // date the server clears the rule itself.
    const wasDraft = draftOf(parseRepeat(was.repeatRule ?? null));
    if (nextDue && (!sameDraft(repeat, wasDraft) || (repeat && nextDue !== was.dueDate))) {
      const rule = repeat ? formatRepeat(withStart({ ...repeat, start: nextDue }, nextDue)) : null;
      if (rule !== (was.repeatRule ?? null)) fields.repeat_rule = rule;
    }
    const nextFrom: RepeatFrom = repeat && isPlain({ ...repeat, start: '2000-01-01' }) ? repeatFrom : 'due';
    if (nextDue && nextFrom !== (was.repeatFrom ?? 'due')) fields.repeat_from = nextFrom;
    // Waiting-for (S-11): a waiting task always has a follow-up (picked, or the default).
    const name = waitingName(waiting.name);
    if (name !== (was.waitingFor ?? null)) fields.waiting_for = name;
    const follow = name ? (followPhrase ?? waiting.followUp ?? defaultFollowUp(today, nextDue)) : null;
    if (name && follow !== (was.followUpOn ?? null)) fields.follow_up_on = follow;
    return { fields };
  }

  /**
   * Saves what changed and moves the form's starting point on to it. Resolves false when a field
   * can't be saved as it stands (shown as the error) or the device store refused the write.
   */
  async function persist(): Promise<boolean> {
    const collected = collect();
    if ('error' in collected) {
      setError(collected.error);
      return false;
    }
    setError(null);
    const { fields } = collected;
    if (Object.keys(fields).length === 0) return true;
    try {
      await update(task.id, fields);
    } catch {
      setError("Couldn't save on this device. Try again.");
      return false;
    }
    setInitial((was) => {
      const next = { ...was.task } as Record<string, unknown>;
      for (const [field, value] of Object.entries(fields)) {
        const key = taskEntity.fieldToKey[field];
        if (key) next[key] = value;
      }
      return {
        task: next as unknown as PendingTask,
        listId: 'list_id' in fields ? (fields.list_id ?? null) : was.listId,
        projectId: 'project_id' in fields ? (fields.project_id ?? null) : was.projectId,
      };
    });
    if (dueMoves) setDue((was) => ({ ...was, date: nextDue, phrase: '' }));
    return true;
  }

  // Saves by itself a moment after the last edit, except while the date or waiting sheet is open
  // (half-typed dates are saved once, on Done). Also saves when the page closes.
  const formState = JSON.stringify([title, notes, due, start, important, urgent, durationText, listId, projectId, tagIds, keywordsText, reminders, repeat, repeatFrom, waiting]);
  // The date picker holds its own draft until OK; the waiting sheet's typed follow-up waits for Done.
  const paused = sheet === 'waiting';
  const persistRef = useRef(persist);
  useEffect(() => {
    persistRef.current = persist;
  });
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => void persistRef.current(), 600);
    return () => clearTimeout(timer);
  }, [formState, paused]);
  useEffect(() => () => void persistRef.current(), []);

  async function leave() {
    if (await persist()) onClose();
  }

  /** "Restore" on an earlier version of the notes: saved now as an ordinary edit (S-15). */
  async function restoreNotes(text: string): Promise<string | null> {
    if (notes !== (initial.task.notes ?? '')) return 'Wait a moment for your notes to save, then restore.';
    try {
      await update(task.id, { notes: text });
    } catch {
      return "Couldn't restore it on this device. Try again.";
    }
    setNotes(text);
    setInitial((was) => ({ ...was, task: { ...was.task, notes: text } }));
    return null;
  }

  /** The task's dates, time, length, reminders and repeat as the date picker edits them. */
  const whenValue: WhenValue = {
    dueDate: dueResolved.date,
    dueTime: dueResolved.time,
    durationMinutes: typeof duration === 'number' && !Number.isNaN(duration) ? duration : null,
    startDate: startResolved.date,
    startTime: startResolved.time,
    reminders,
    repeat,
    repeatFrom,
  };

  /** OK in the date picker: everything it holds at once, so autosave sends one edit. */
  function applyWhen(next: WhenValue) {
    setDue({ date: next.dueDate, phrase: '', time: next.dueTime ?? '' });
    setStart({ date: next.startDate, phrase: '', time: next.startTime ?? '' });
    setDurationText(next.durationMinutes ? String(next.durationMinutes) : '');
    setReminders(next.reminders);
    setRepeat(next.repeat);
    setRepeatFrom(next.repeatFrom);
    setSheet(null);
  }

  /** Sorts this task with AI now, even if it was sorted before; fields the owner set stay. */
  async function sortNow() {
    if (!(await persist())) return setSortNote('Fix the field above first, then sort.');
    setSorting(true);
    setSortNote('Sorting…');
    const outcome = await sortWithAi([task.id]);
    setSorting(false);
    if (!outcome.ok) return setSortNote(outcome.message);
    if (outcome.failed > 0) return setSortNote("The AI couldn't sort it right now. Try again later.");
    if (outcome.sorted === 0 && outcome.busy > 0) return setSortNote('Already being sorted — try again in a moment.');
    onSorted();
  }

  async function handleDelete() {
    try {
      const subtaskIds = await remove(task.id);
      const n = subtaskIds.length;
      showUndo(`Deleted "${task.title}"${n ? ` and ${n} ${n === 1 ? 'subtask' : 'subtasks'}` : ''}`, () =>
        void restore(task.id, subtaskIds),
      );
      onClose();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  /** "Duplicate": a copy of the task (and its open subtasks) beside it, with Undo. */
  async function duplicate() {
    if (!(await persist())) return;
    const rows = duplicateRows(task, tasks, randomUuid);
    try {
      await importRows(rows);
      showUndo(`Duplicated "${task.title}"`, () => void remove(rows[0].id));
    } catch {
      setError("Couldn't duplicate on this device. Try again.");
    }
  }

  async function copyLink() {
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin ?? '';
    const ok = await copyText(`${origin}/task/${task.id}`);
    showActions(ok ? 'Link copied' : "Couldn't copy the link", []);
  }

  const offline = syncState === 'offline';
  const done = !!task.completedAt;
  const colours = quadrantColours(theme, priority.quadrant);
  const overdue = !done && nextDue !== null && nextDue < today;
  const dateLabel = nextDue ? whenLabel({ ...whenValue, dueDate: nextDue }, today) : 'Set a date';
  const listName = listId ? displayName(lists.find((l) => l.id === listId)?.name ?? 'List') : 'Inbox';
  const selectedTags = liveTags(tags).filter((t) => tagIds.includes(t.id));
  const postponed = statsByTask(postponements).get(task.id);
  const hasAttachments = attachments.length > 0 || queued.length > 0;
  const hasResearch = (research.runs?.length ?? 0) > 0 || !!researchSuggested(task);
  const waitName = waitingName(waiting.name);
  const pickedPriority = priorityKey(important, urgent);

  // The details that have a value, under the tags; each opens its sheet.
  const details: { key: string; icon: IconName; label: string; sheet: SheetName; tone?: string }[] = [];
  if (waitName) {
    const follow = followPhrase ?? waiting.followUp ?? defaultFollowUp(today, nextDue);
    details.push({ key: 'waiting', icon: 'hourglass', label: `Waiting for ${waitName}${follow ? ` · follow up ${formatDay(follow, null, now).toLowerCase()}` : ''}`, sheet: 'waiting' });
  }
  if (startResolved.date) details.push({ key: 'start', icon: 'sunrise', label: `Starts ${formatDay(startResolved.date, startResolved.time, now).toLowerCase()}`, sheet: 'date' });
  if (duration) details.push({ key: 'duration', icon: 'timer', label: `Takes ${formatDuration(duration)}`, sheet: 'time' });
  if (picked && !parent) details.push({ key: 'project', icon: 'briefcase', label: `Project: ${picked.name}`, sheet: 'project' });
  if (parent && currentProject) details.push({ key: 'project', icon: 'briefcase', label: `Project: ${currentProject.name}, from its parent`, sheet: 'more' });
  if (postponed) details.push({ key: 'postponed', icon: 'redo', label: `Postponed ${postponed.count}× · ${postponed.days} ${postponed.days === 1 ? 'day' : 'days'} slipped`, sheet: 'postponed', tone: postponed.chronic ? theme.warning : undefined });
  if (keywordsText.trim()) details.push({ key: 'keywords', icon: 'tag', label: `Keywords: ${parseKeywords(keywordsText).join(', ')}`, sheet: 'keywords' });

  const moreItems: (MenuItem | { key: string; heading: string })[] = [
    ...(done
      ? []
      : [
          {
            key: 'breakdown',
            label: 'Break down with AI',
            icon: 'subtask' as const,
            hint: offline ? OFFLINE_TEXT : 'Proposes subtasks you edit before saving',
            disabled: offline || breakingDown,
            tone: 'accent' as const,
            onPress: () => setBreakingDown(true),
          },
          {
            key: 'ask',
            label: 'Ask Kairos about this task',
            icon: 'chat' as const,
            hint: offline ? OFFLINE_TEXT : undefined,
            disabled: offline,
            tone: 'accent' as const,
            onPress: () => router.push({ pathname: '/chat', params: { taskId: task.id } }),
          },
          { key: 'research', label: 'Research options', icon: 'globe' as const, hint: 'Places, products or how-to, top 3', tone: 'accent' as const, onPress: () => setShown((s) => ({ ...s, research: true })) },
          { key: 'sort', label: sorting ? 'Sorting…' : 'Sort with AI', icon: 'sparkles' as const, hint: 'List, tags and priority; fields you set stay', tone: 'accent' as const, disabled: sorting, onPress: () => void sortNow() },
        ]),
    { key: 'h-details', heading: 'Details' },
    { key: 'waiting', label: 'Waiting for…', icon: 'hourglass', hint: waitName ?? 'Someone else owes it', onPress: () => setSheet('waiting') },
    { key: 'time', label: 'Duration, estimate and timer', icon: 'timer', hint: duration ? formatDuration(duration) : undefined, onPress: () => setSheet('time') },
    ...(parent ? [] : [{ key: 'project', label: 'Project', icon: 'briefcase' as const, hint: picked?.name ?? 'None', onPress: () => setSheet('project') }]),
    { key: 'keywords', label: 'Keywords', icon: 'tag', hint: keywordsText.trim() || undefined, onPress: () => setSheet('keywords') },
    { key: 'attachments', label: 'Attachments', icon: 'paperclip', hint: 'Photos and files', onPress: () => setShown((s) => ({ ...s, attachments: true })) },
    { key: 'h-task', heading: 'Task' },
    { key: 'duplicate', label: 'Duplicate', icon: 'copy', hint: task.parentId ? undefined : 'With its checklist and open subtasks', onPress: () => void duplicate() },
    ...(Platform.OS === 'web' ? [{ key: 'link', label: 'Copy link', icon: 'link' as const, onPress: () => void copyLink() }] : []),
    { key: 'delete', label: 'Delete task', icon: 'trash', tone: 'danger', onPress: () => void handleDelete() },
  ];

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, styles.barPadded]}>
        {embedded ? (
          <IconButton icon="x" variant="outline" accessibilityLabel="Close the task" onPress={() => void leave()} />
        ) : (
          <BackButton onPress={() => void leave()} />
        )}
        <Pressable
          role="button"
          accessibilityLabel={`List: ${listName}. Move to another list`}
          onPress={() => setSheet('list')}
          style={(state) => [
            styles.listChip,
            { backgroundColor: (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : theme.backgroundElement, borderColor: theme.border },
            webOnly<ViewStyle>({ cursor: 'pointer' }),
          ]}>
          <Icon name={listId ? 'list' : 'inbox'} size={15} color={theme.textSecondary} />
          <ThemedText type="smallBold" numberOfLines={1} style={styles.listChipText}>
            {listName}
          </ThemedText>
          <Icon name="chevronDown" size={14} color={theme.textTertiary} />
        </Pressable>
        <View style={styles.flex} />
        {task.pending ? <Pill label="Not synced" icon="offline" /> : null}
        <IconButton icon="more" variant="outline" accessibilityLabel="More" accessibilityHint="AI help, waiting for, time, project, attachments, delete" onPress={() => setSheet('more')} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {parent ? (
          <Pressable role="link" onPress={() => onOpen(parent.id)} style={styles.parent}>
            <Icon name="subtask" size={14} color="textSecondary" />
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.flex}>
              Subtask of <ThemedText type="smallBold" style={{ color: theme.accent }}>{parent.title}</ThemedText>
            </ThemedText>
          </Pressable>
        ) : null}

        <View style={styles.whenRow}>
          <CheckCircle
            done={done}
            quadrant={priority.quadrant}
            size={26}
            accessibilityLabel={done ? `Mark "${task.title}" not done` : `Complete "${task.title}"`}
            onPress={() => void completeTask(task, !done)}
          />
          <Pressable
            role="button"
            accessibilityLabel={`${nextDue ? `Due ${dateLabel}` : 'No date'}${repeat ? ', repeats' : ''}${reminders.length ? `, ${reminders.length} reminders` : ''}. Change`}
            onPress={() => setSheet('date')}
            style={(state) => [
              styles.dateChip,
              { backgroundColor: (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : 'transparent' },
              webOnly<ViewStyle>({ cursor: 'pointer' }),
            ]}>
            <Icon name="calendar" size={16} color={overdue ? theme.danger : nextDue ? theme.accent : theme.textSecondary} />
            <ThemedText type="smallBold" style={{ color: overdue ? theme.danger : nextDue ? theme.accent : theme.textSecondary }}>
              {dateLabel}
            </ThemedText>
            {reminders.length > 0 && nextDue ? <Icon name="bell" size={14} color={theme.textTertiary} /> : null}
            {repeat && nextDue ? <Icon name="repeat" size={14} color={theme.textTertiary} /> : null}
          </Pressable>
          <View style={styles.flex} />
          <Pressable
            role="button"
            accessibilityLabel={`Priority: ${QUADRANT_LABEL[priority.quadrant]}. Change`}
            onPress={() => setSheet('priority')}
            hitSlop={8}
            style={(state) => [
              styles.flag,
              { backgroundColor: (state as { hovered?: boolean }).hovered ? colours.soft : 'transparent' },
              webOnly<ViewStyle>({ cursor: 'pointer' }),
            ]}>
            <Icon name="flag" size={19} color={colours.fg} filled={pickedPriority !== 'none'} />
          </Pressable>
        </View>

        <View style={styles.titleBox}>
          <ThemedTextInput
            bare
            multiline
            value={title}
            onChangeText={setTitle}
            accessibilityLabel="Title"
            autoCapitalize="sentences"
            placeholder="What needs doing?"
            onContentSizeChange={(e) => setTitleHeight(e.nativeEvent.contentSize.height)}
            style={[styles.title, done ? { color: theme.textTertiary, textDecorationLine: 'line-through' } : null, { height: Math.max(30, titleHeight) }]}
          />
          <AiMark change={aiFields.get('title')} onValue={takeAiValue} />
        </View>
        {task.rawInput !== task.title ? (
          <ThemedText type="caption" themeColor="textTertiary">
            Captured as “{task.rawInput}”
          </ThemedText>
        ) : null}
        {sortNote ? <Pill label={sortNote} icon="sparkles" tone="accent" mono={false} style={styles.alignStart} /> : null}
        {error ? (
          <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
            {error}
          </ThemedText>
        ) : null}

        <View style={styles.top}>
          <ResearchChoice research={research} />
          <AiSuggestions
            task={task}
            onValue={takeAiValue}
            onDeleted={onClose}
            onMerged={onOpen}
          />
          {/* S-21: a decision changes saved fields, so the form starts again from the saved task. */}
          {isStuck(task, postponements) ? (
            <StuckDecisions
              task={task}
              variant="card"
              onBreakdown={() => setBreakingDown(true)}
              guard={() => {
                const collected = collect();
                return 'error' in collected || Object.keys(collected.fields).length > 0 ? 'Wait a moment for your edits to save, then decide.' : null;
              }}
              onDone={(outcome) => (outcome === 'deleted' ? onClose() : onSorted())}
            />
          ) : null}
          <TaskSource task={task} />
          <PhotoReadingState taskId={task.id} />
        </View>

        <FlatFieldGroups.Provider value>
          <View style={styles.body}>
            <TaskNotes value={notes} onChange={setNotes} footer={<NoteHistory taskId={task.id} offline={offline} onRestore={restoreNotes} />} />
            <TaskChecklist task={task} />
            {breakingDown ? <TaskBreakdown task={task} onClose={() => setBreakingDown(false)} /> : null}
            {/* One level only: a subtask has no subtasks of its own. */}
            {task.parentId ? null : <TaskSubtasks task={task} listId={currentList} />}
            {hasAttachments || shown.attachments ? <TaskAttachments taskId={task.id} /> : null}
            {hasResearch || shown.research ? <TaskResearch task={task} research={research} /> : null}
          </View>
        </FlatFieldGroups.Provider>

        <View style={[styles.tagsRow, { borderTopColor: theme.border }]}>
          {selectedTags.map((t) => (
            <Pressable key={t.id} role="button" accessibilityLabel={`Tag ${displayName(t.name)}. Change tags`} onPress={() => setSheet('tags')}>
              <TagChip name={t.name} colour={t.colour} icon={t.icon} selected />
            </Pressable>
          ))}
          <Pressable
            role="button"
            accessibilityLabel={selectedTags.length ? 'Change tags' : 'Add a tag'}
            onPress={() => setSheet('tags')}
            style={[styles.addTag, { borderColor: theme.border }, webOnly<ViewStyle>({ cursor: 'pointer' })]}>
            <Icon name="hash" size={14} color={theme.textSecondary} />
            <ThemedText type="caption" themeColor="textSecondary">
              {selectedTags.length ? 'Tags' : 'Add a tag'}
            </ThemedText>
          </Pressable>
          <AiMark change={aiFields.get('tag_ids')} onValue={takeAiValue} />
        </View>

        {details.length > 0 ? (
          <View style={styles.details}>
            {details.map((d) => (
              <Pressable
                key={d.key}
                role="button"
                accessibilityLabel={`${d.label}. Change`}
                onPress={() => setSheet(d.sheet)}
                style={(state) => [
                  styles.detail,
                  (state as { hovered?: boolean }).hovered || state.pressed ? { backgroundColor: theme.backgroundSelected } : null,
                  webOnly<ViewStyle>({ cursor: 'pointer' }),
                ]}>
                <Icon name={d.icon} size={16} color={d.tone ?? theme.textSecondary} />
                <ThemedText type="small" numberOfLines={1} style={[styles.flex, { color: d.tone ?? theme.textSecondary }]}>
                  {d.label}
                </ThemedText>
                <Icon name="chevronRight" size={15} color={theme.textTertiary} />
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>

      {/* TickTick's date picker: date, time, length, reminders and repeat, saved once on OK. */}
      <DatePicker visible={sheet === 'date'} onClose={() => setSheet(null)} value={whenValue} onDone={applyWhen} now={now} />

      <Sheet visible={sheet === 'postponed'} onClose={() => setSheet(null)} anchored title="Postponed">
        <PostponeHistory task={task} onMoved={(date) => takeAiValue('due_date', date)} />
      </Sheet>

      <Sheet visible={sheet === 'priority'} onClose={() => setSheet(null)} anchored title="Priority">
        <View style={[styles.quadrant, { backgroundColor: colours.soft }]}>
          <ThemedText type="small" style={{ color: colours.fg }} accessibilityLabel={`Now quadrant ${priority.quadrant}: ${QUADRANT_LABEL[priority.quadrant]}`}>
            <ThemedText type="smallBold" style={{ color: colours.fg }}>
              Now: {QUADRANT_LABEL[priority.quadrant]}
            </ThemedText>
            {reason ? ` — ${reason}` : ''}
          </ThemedText>
        </View>
        <MenuRows
          onDone={() => setSheet(null)}
          items={PRIORITY_CHOICES.map((c) => ({
            key: c.key,
            label: c.label,
            hint: c.hint,
            icon: c.quadrant ? 'flag' : 'sparkles',
            iconColour: c.quadrant ? quadrantColours(theme, c.quadrant).fg : undefined,
            selected: pickedPriority === c.key,
            onPress: () => {
              setImportant(c.important);
              setUrgent(c.urgent);
            },
          }))}
        />
        <View style={styles.aiMarks}>
          <AiMark change={aiFields.get('important')} onValue={takeAiValue} />
          <AiMark change={aiFields.get('urgent')} onValue={takeAiValue} />
        </View>
      </Sheet>

      <Sheet visible={sheet === 'list'} onClose={() => setSheet(null)} anchored title="Move to list">
        <AiMark change={aiFields.get('list_id')} onValue={takeAiValue} />
        <MenuRows
          onDone={() => setSheet(null)}
          items={[
            { key: 'inbox', label: 'Inbox', icon: 'inbox', selected: listId === null, onPress: () => setListId(null) },
            ...tree.loose.map(({ list }) => ({ key: list.id, label: displayName(list.name), icon: iconFor(list, 'list'), selected: listId === list.id, onPress: () => setListId(list.id) })),
            ...tree.folders
              .filter(({ lists: inFolder }) => inFolder.length > 0)
              .flatMap(({ folder, lists: inFolder }) => [
                { key: `f-${folder.id}`, heading: folder.name },
                ...inFolder.map(({ list }) => ({ key: list.id, label: displayName(list.name), icon: iconFor(list, 'list'), selected: listId === list.id, onPress: () => setListId(list.id) })),
              ]),
          ]}
        />
      </Sheet>

      <Sheet visible={sheet === 'tags'} onClose={() => setSheet(null)} anchored title="Tags" footer={<Button label="Done" icon="check" variant="primary" fullWidth onPress={() => setSheet(null)} />}>
        {liveTags(tags).length > 0 ? (
          <View style={styles.choices}>
            {liveTags(tags).map((t) => (
              <TagChip key={t.id} name={t.name} colour={t.colour} icon={t.icon} selected={tagIds.includes(t.id)} onPress={() => toggleTag(t.id)} />
            ))}
          </View>
        ) : null}
        <ThemedTextInput
          value={newTag}
          onChangeText={setNewTag}
          onSubmitEditing={() => void addTag()}
          placeholder="New tag — type a name, then Enter"
          accessibilityLabel="Add a tag"
        />
      </Sheet>

      <Sheet visible={sheet === 'waiting'} onClose={() => setSheet(null)} anchored title="Waiting for" footer={<Button label="Done" icon="check" variant="primary" fullWidth onPress={() => setSheet(null)} />}>
        <WaitingField
          draft={waiting}
          onChange={setWaiting}
          people={knownPeople(tasks, waiting.name)}
          defaultFollowUp={defaultFollowUp(today, nextDue)}
          phraseDate={followPhrase}
          phraseInvalid={followPhraseInvalid}
          count={task.followUpCount ?? 0}
          lastOn={task.followedUpOn ?? null}
          today={today}
          now={now}
        />
      </Sheet>

      <Sheet visible={sheet === 'time'} onClose={() => setSheet(null)} anchored title="Time">
        <Label>Duration</Label>
        <View style={styles.choices} role="radiogroup" accessibilityLabel="Duration">
          {DURATIONS.map((minutes) => (
            <Choice key={minutes} label={formatDuration(minutes)} selected={duration === minutes} onPress={() => setDurationText(String(minutes))} />
          ))}
          <Choice label="None" selected={duration === null} onPress={() => setDurationText('')} />
        </View>
        <ThemedTextInput
          value={durationText}
          onChangeText={setDurationText}
          placeholder="Or type minutes — e.g. 45"
          accessibilityLabel="Duration in minutes"
          keyboardType="number-pad"
        />
        {durationInvalid ? (
          <ThemedText type="small" style={{ color: theme.danger }}>
            A whole number of minutes, more than 0
          </ThemedText>
        ) : null}
        <TaskEstimate task={task} onUse={takeEstimate} />
        <ReadyBy task={task} onDueSet={(date) => takeAiValue('due_date', date)} />
        <TaskTimer task={task} focusTimeSpent={focusTimeSpent} />
      </Sheet>

      <Sheet visible={sheet === 'project'} onClose={() => setSheet(null)} anchored title="Project">
        {choices.length > 0 ? (
          <MenuRows
            onDone={() => setSheet(null)}
            items={[
              { key: 'none', label: 'None', icon: 'x', selected: !choices.some((p) => p.id === projectId), onPress: () => setProjectId(null) },
              ...choices.map((p) => ({
                key: p.id,
                label: p.completedAt ? `${p.name} (completed)` : p.name,
                icon: 'briefcase' as const,
                selected: projectId === p.id,
                onPress: () => setProjectId(p.id),
              })),
            ]}
          />
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            No projects yet. Add one under Projects & goals in the list menu.
          </ThemedText>
        )}
      </Sheet>

      <Sheet visible={sheet === 'keywords'} onClose={() => setSheet(null)} anchored title="Keywords">
        <AiMark change={aiFields.get('keywords')} onValue={takeAiValue} />
        <ThemedTextInput
          value={keywordsText}
          onChangeText={setKeywordsText}
          placeholder="Words that help find and sort it, separated by commas"
          accessibilityLabel="Keywords"
          autoCapitalize="none"
        />
      </Sheet>

      <MenuSheet visible={sheet === 'more'} onClose={() => setSheet(null)} items={moreItems} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  missing: {
    flex: 1,
    paddingHorizontal: Spacing.three + Spacing.one,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  barPadded: {
    paddingHorizontal: Spacing.three + Spacing.one,
  },
  listChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    maxWidth: 220,
    paddingHorizontal: Spacing.three - 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  listChipText: {
    flexShrink: 1,
  },
  scroll: {
    gap: Spacing.three - 4,
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.six,
  },
  parent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
  },
  whenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.two,
  },
  dateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.pill,
  },
  flag: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  title: {
    flex: 1,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: 700,
    letterSpacing: -0.6,
    paddingVertical: 0,
  },
  alignStart: {
    alignSelf: 'flex-start',
  },
  top: {
    gap: Spacing.three - 4,
  },
  body: {
    gap: Spacing.three,
    paddingTop: Spacing.one,
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.three - 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  addTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  details: {
    gap: 2,
    marginHorizontal: -Spacing.two,
  },
  detail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 40,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.md,
  },
  quadrant: {
    padding: Spacing.three - 4,
    borderRadius: Radius.md,
  },
  aiMarks: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
