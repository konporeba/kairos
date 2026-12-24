import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AiMark, AiSuggestions } from '@/components/ai-suggestions';
import { Backdrop } from '@/components/backdrop';
import { Button, IconButton } from '@/components/button';
import { Icon } from '@/components/icon';
import { Kicker } from '@/components/kicker';
import { Pill, QuadrantBadge } from '@/components/pill';
import { BackButton } from '@/components/screen-header';
import { FieldGroup } from '@/components/field-group';
import { EmptyState } from '@/components/section-header';
import { Segmented } from '@/components/segmented';
import { PostponeHistory } from '@/components/postpone-history';
import { ReadyBy } from '@/components/ready-by';
import { ReminderField } from '@/components/reminder-field';
import { NoteHistory } from '@/components/note-history';
import { RepeatField } from '@/components/repeat-field';
import { StuckDecisions } from '@/components/stuck-decisions';
import { type WaitingDraft, WaitingField } from '@/components/waiting-field';
import { Choice } from '@/components/choice';
import { type DateDraft, DateFields, resolveDate } from '@/components/date-fields';
import { TagChip } from '@/components/tag-chip';
import { TaskAttachments } from '@/components/task-attachments';
import { TaskBreakdown } from '@/components/task-breakdown';
import { TaskChecklist } from '@/components/task-checklist';
import { ResearchChoice, TaskResearch } from '@/components/task-research';
import { TaskEstimate } from '@/components/task-estimate';
import { TaskNotes } from '@/components/task-notes';
import { PhotoReadingState } from '@/components/photo-reading';
import { TaskSource } from '@/components/task-source';
import { TaskSubtasks } from '@/components/task-subtasks';
import { TaskTimer } from '@/components/task-timer';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showUndo, UndoToast } from '@/components/undo-toast';
import { quadrantColours, Radius, Spacing, WideBreakpoint } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { useResearch } from '@/hooks/use-research';
import { aiFieldsOf } from '@/lib/ai-changes';
import { parseCapture } from '@/lib/capture-parser';
import { liveListId, liveListIds, listTree } from '@/lib/lists';
import { isStuck } from '@/lib/postponements';
import { isActive, projectChoices, projectOf } from '@/lib/projects';
import { QUADRANT_LABEL, quadrantOf } from '@/lib/priority';
import {
  draftOf,
  firstOnOrAfter,
  formatRepeat,
  isPlain,
  parseRepeat,
  type RepeatDraft,
  type RepeatFrom,
  sameDraft,
  withStart,
} from '@/lib/recurrence';
import { type Reminder, sameReminder } from '@/lib/reminders';
import { liveTags, matchTag } from '@/lib/tags';
import { formatDay, formatDuration, liveParent, localDay, type PendingTask, type TaskFields, taskEntity, waitingName } from '@/lib/tasks';
import { defaultFollowUp, knownPeople } from '@/lib/waiting';
import { OFFLINE_TEXT } from '@/lib/chat';

const DURATIONS = [15, 30, 60, 90];

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export default function TaskDetailScreen() {
  // focus=time: opened from the completion toast's "Other", to type how long it took (S-19).
  // breakdown=1: opened from a stuck prompt's "Break down" (S-21), with the breakdown open.
  const { id, focus, breakdown } = useLocalSearchParams<{ id: string; focus?: string; breakdown?: string }>();
  const { tasks, loaded } = useTasks();
  const task = tasks.find((t) => t.id === id && !t.deletedAt);
  // Bumped after "Sort with AI" so the form starts again from the sorted task.
  const [version, setVersion] = useState(0);
  // breakdown=1 opens the breakdown once: a later reload of the form (a decision, Sort with AI)
  // must not open it again and ask the AI again, so the flag is taken from the address.
  const [breakdownOnOpen, setBreakdownOnOpen] = useState(breakdown === '1');
  useEffect(() => {
    if (breakdown === '1') router.setParams({ breakdown: undefined });
  }, [breakdown]);

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        {!loaded ? null : task ? (
          <TaskEditor
            key={`${task.id}:${version}`}
            task={task}
            focusTimeSpent={focus === 'time'}
            openBreakdown={breakdownOnOpen}
            onSorted={() => {
              setBreakdownOnOpen(false);
              setVersion((v) => v + 1);
            }}
          />
        ) : (
          <View style={styles.missing}>
            <View style={styles.bar}>
              <BackButton onPress={goBack} />
            </View>
            <EmptyState icon="search" title="Task not found" hint="It may have been deleted on another device." />
          </View>
        )}
        <View style={styles.toast}>
          <UndoToast />
        </View>
      </SafeAreaView>
    </ThemedView>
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

function TaskEditor({
  task,
  focusTimeSpent,
  openBreakdown,
  onSorted,
}: {
  task: PendingTask;
  focusTimeSpent: boolean;
  openBreakdown: boolean;
  onSorted: () => void;
}) {
  const theme = useTheme();
  const twoColumns = useWindowDimensions().width >= WideBreakpoint;
  const { update, remove, restore, folders, lists, tasks, tags, createTag, taskById, aiChanges, sortWithAi, settings, projects, postponements, syncState } =
    useTasks();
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
  // What the form started from. Save sends only fields the owner changed from these, so an edit
  // that syncs in from another device (or the AI) while the screen is open is not reverted.
  const [initial, setInitial] = useState(() => ({ task, listId: currentList, projectId: currentProject?.id ?? null }));

  const [title, setTitle] = useState(task.title);
  // The title box grows with its text (a multiline field does not on the web).
  const [titleHeight, setTitleHeight] = useState(34);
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

  /**
   * A field took a value from the AI log (accepted suggestion or undo): show it, and treat it as
   * the form's starting value, so it is neither "unsaved" nor sent again on Save.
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

  /** "Restore" on an earlier version of the notes: saved now as an ordinary edit (S-15). */
  async function restoreNotes(text: string): Promise<string | null> {
    if (notes !== (initial.task.notes ?? '')) return 'Save or undo your changes to the notes first, then restore.';
    try {
      await update(task.id, { notes: text });
    } catch {
      return "Couldn't restore it on this device. Try again.";
    }
    setNotes(text);
    setInitial((was) => ({ ...was, task: { ...was.task, notes: text } }));
    return null;
  }

  /** A repeat picked on a task with no due date: due on its first occurrence from today. */
  function changeRepeat(draft: RepeatDraft | null, from: RepeatFrom) {
    setRepeat(draft);
    setRepeatFrom(from);
    if (draft && !nextDue) {
      const today = localDay(now);
      const first = firstOnOrAfter({ ...draft, start: today }, today);
      if (first) setDue((was) => ({ ...was, date: first, phrase: '' }));
    }
  }

  async function save() {
    const collected = collect();
    if ('error' in collected) return setError(collected.error);
    const { fields } = collected;
    try {
      if (Object.keys(fields).length > 0) await update(task.id, fields);
      goBack();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  /** Sorts this task with AI now, even if it was sorted before; fields the owner set stay. */
  async function sortNow() {
    const collected = collect();
    if ('error' in collected || Object.keys(collected.fields).length > 0) {
      return setSortNote('Save or undo your changes first, then sort.');
    }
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
      goBack();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  const offline = syncState === 'offline';
  const done = !!task.completedAt;

  const main = (
    <>
      <TaskNotes
        value={notes}
        onChange={setNotes}
        footer={<NoteHistory taskId={task.id} offline={offline} onRestore={restoreNotes} />}
      />
      <TaskAttachments taskId={task.id} />
      <TaskChecklist task={task} />

      {done ? null : (
        <View style={styles.aiRow}>
          {breakingDown ? null : (
            <Button
              label={offline ? 'Break down · offline' : 'Break down with AI'}
              icon="subtask"
              size="sm"
              variant="soft"
              disabled={offline}
              accessibilityHint="The AI proposes subtasks you edit before saving"
              onPress={() => setBreakingDown(true)}
            />
          )}
          <Button
            label="Ask about this task"
            icon="chat"
            size="sm"
            variant="soft"
            disabled={offline}
            accessibilityHint={offline ? OFFLINE_TEXT : 'Opens a chat with this task in context'}
            onPress={() => router.push({ pathname: '/chat', params: { taskId: task.id } })}
          />
        </View>
      )}
      {breakingDown ? <TaskBreakdown task={task} onClose={() => setBreakingDown(false)} /> : null}

      <TaskResearch task={task} research={research} />

      {/* One level only: a subtask has no subtasks of its own. */}
      {task.parentId ? null : <TaskSubtasks task={task} listId={currentList} />}
    </>
  );

  const side = (
    <>
      <FieldGroup title="Priority" icon="target" right={<QuadrantBadge quadrant={priority.quadrant} long />}>
        <Label right={<AiMark change={aiFields.get('important')} onValue={takeAiValue} />}>Important</Label>
        <Segmented
          size="sm"
          accessibilityLabel="Important"
          segments={[
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
            { value: 'unset', label: 'Not set' },
          ]}
          value={important === true ? 'yes' : important === false ? 'no' : 'unset'}
          onChange={(v) => setImportant(v === 'yes' ? true : v === 'no' ? false : null)}
        />
        <Label right={<AiMark change={aiFields.get('urgent')} onValue={takeAiValue} />}>Urgent</Label>
        <Segmented
          size="sm"
          accessibilityLabel="Urgent"
          segments={[
            { value: 'auto', label: 'Auto' },
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ]}
          value={urgent === true ? 'yes' : urgent === false ? 'no' : 'auto'}
          onChange={(v) => setUrgent(v === 'yes' ? true : v === 'no' ? false : null)}
        />
        <View style={[styles.quadrant, { backgroundColor: quadrantColours(theme, priority.quadrant).soft }]}>
          <ThemedText
            type="small"
            style={{ color: quadrantColours(theme, priority.quadrant).fg }}
            accessibilityLabel={`Quadrant ${priority.quadrant}: ${QUADRANT_LABEL[priority.quadrant]}`}>
            <ThemedText type="smallBold" style={{ color: quadrantColours(theme, priority.quadrant).fg }}>
              Q{priority.quadrant} · {QUADRANT_LABEL[priority.quadrant]}
            </ThemedText>
            {reason ? ` — ${reason}` : ''}
          </ThemedText>
        </View>
      </FieldGroup>

      <FieldGroup title="When" icon="calendar">
        <DateFields label="Due" draft={due} onChange={setDue} now={now} />
        <PostponeHistory task={task} onMoved={(date) => takeAiValue('due_date', date)} />
        <ReminderField
          reminders={reminders}
          dueDate={nextDue}
          dueTime={nextDue ? dueResolved.time : null}
          timeZone={settings.timeZone}
          onChange={setReminders}
        />
        <RepeatField draft={repeat} from={repeatFrom} day={nextDue ?? localDay(now)} now={now} onChange={changeRepeat} />
        <DateFields label="Start" draft={start} onChange={setStart} now={now} />
        {dueMoves && startResolved.date ? (
          <ThemedText type="small" style={{ color: theme.warning }}>
            Starts after it is due: the due date moves to {formatDay(startResolved.date, null, now)} on save.
          </ThemedText>
        ) : null}
      </FieldGroup>

      <FieldGroup title="Waiting for" icon="hourglass">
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
      </FieldGroup>

      <FieldGroup title="Organise" icon="folder">
        <Label right={<AiMark change={aiFields.get('list_id')} onValue={takeAiValue} />}>List</Label>
        <View style={styles.choices} role="radiogroup" accessibilityLabel="List">
          <Choice label="Inbox" selected={listId === null} onPress={() => setListId(null)} />
          {tree.loose.map(({ list }) => (
            <Choice key={list.id} label={list.name} selected={listId === list.id} onPress={() => setListId(list.id)} />
          ))}
        </View>
        {tree.folders
          .filter(({ lists: inFolder }) => inFolder.length > 0)
          .map(({ folder, lists: inFolder }) => (
            <View key={folder.id} style={styles.section}>
              <ThemedText type="kicker" themeColor="textTertiary">
                {folder.name}
              </ThemedText>
              <View style={styles.choices} role="radiogroup" accessibilityLabel={`Lists in ${folder.name}`}>
                {inFolder.map(({ list }) => (
                  <Choice key={list.id} label={list.name} selected={listId === list.id} onPress={() => setListId(list.id)} />
                ))}
              </View>
            </View>
          ))}

        {parent ? (
          currentProject ? (
            <ThemedText type="small" themeColor="textSecondary">
              Project: {currentProject.name}, from its parent
            </ThemedText>
          ) : null
        ) : choices.length > 0 ? (
          <>
            <Label>Project</Label>
            <View style={styles.choices} role="radiogroup" accessibilityLabel="Project">
              <Choice label="None" selected={!choices.some((p) => p.id === projectId)} onPress={() => setProjectId(null)} />
              {choices.map((p) => (
                <Choice
                  key={p.id}
                  label={p.completedAt ? `${p.name} (completed)` : p.name}
                  selected={projectId === p.id}
                  onPress={() => setProjectId(p.id)}
                />
              ))}
            </View>
          </>
        ) : null}

        <Label right={<AiMark change={aiFields.get('tag_ids')} onValue={takeAiValue} />}>Tags</Label>
        {liveTags(tags).length > 0 ? (
          <View style={styles.choices}>
            {liveTags(tags).map((t) => (
              <TagChip key={t.id} name={t.name} colour={t.colour} selected={tagIds.includes(t.id)} onPress={() => toggleTag(t.id)} />
            ))}
          </View>
        ) : null}
        <ThemedTextInput
          value={newTag}
          onChangeText={setNewTag}
          onSubmitEditing={() => void addTag()}
          placeholder="Add a tag — type a name, then Enter"
          accessibilityLabel="Add a tag"
        />

        <Label right={<AiMark change={aiFields.get('keywords')} onValue={takeAiValue} />}>Keywords</Label>
        <ThemedTextInput
          value={keywordsText}
          onChangeText={setKeywordsText}
          placeholder="Words that help find and sort it, separated by commas"
          accessibilityLabel="Keywords"
          autoCapitalize="none"
        />
      </FieldGroup>

      <FieldGroup title="Time" icon="timer">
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
      </FieldGroup>

      <Button label="Delete task" icon="trash" variant="danger" fullWidth onPress={() => void handleDelete()} />
    </>
  );

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, styles.barPadded]}>
        <BackButton onPress={goBack} />
        <View style={styles.barRight}>
          <IconButton
            icon={sorting ? 'clock' : 'sparkles'}
            variant="outline"
            accessibilityLabel={sorting ? 'Sorting with AI' : 'Sort with AI'}
            accessibilityHint="Sorts it again; fields you set stay"
            onPress={() => void (sorting ? null : sortNow())}
          />
          <IconButton icon="trash" variant="outline" accessibilityLabel="Delete task" onPress={() => void handleDelete()} />
          <Button label="Save" icon="check" variant="primary" onPress={() => void save()} />
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          {parent ? (
            <Pressable role="link" onPress={() => router.replace({ pathname: '/task/[id]', params: { id: parent.id } })} style={styles.parent}>
              <Icon name="subtask" size={14} color="textSecondary" />
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.flex}>
                Subtask of <ThemedText type="smallBold" style={{ color: theme.accent }}>{parent.title}</ThemedText>
              </ThemedText>
            </Pressable>
          ) : null}
          <View style={styles.kickerRow}>
            <Kicker>{done ? 'Done' : currentProject ? currentProject.name : 'Task'}</Kicker>
            <AiMark change={aiFields.get('title')} onValue={takeAiValue} />
          </View>
          <ThemedTextInput
            bare
            multiline
            value={title}
            onChangeText={setTitle}
            accessibilityLabel="Title"
            autoCapitalize="sentences"
            placeholder="What needs doing?"
            onContentSizeChange={(e) => setTitleHeight(e.nativeEvent.contentSize.height)}
            style={[styles.title, { height: Math.max(34, titleHeight) }]}
          />
          {task.rawInput !== task.title ? (
            <ThemedText type="caption" themeColor="textTertiary">
              Captured as “{task.rawInput}”
            </ThemedText>
          ) : null}
          {sortNote ? (
            <Pill label={sortNote} icon="sparkles" tone="accent" mono={false} style={styles.sortNote} />
          ) : null}
          {error ? (
            <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
              {error}
            </ThemedText>
          ) : null}
        </View>

        <View style={styles.top}>
          <ResearchChoice research={research} />
          <AiSuggestions
            task={task}
            onValue={takeAiValue}
            onDeleted={goBack}
            onMerged={(keptId) => router.replace({ pathname: '/task/[id]', params: { id: keptId } })}
          />
          {/* S-21: a decision changes saved fields, so the form starts again from the saved task. */}
          {isStuck(task, postponements) ? (
            <StuckDecisions
              task={task}
              variant="card"
              onBreakdown={() => setBreakingDown(true)}
              // A decision reloads the form from the saved task (below): not over unsaved edits.
              guard={() => {
                const collected = collect();
                return 'error' in collected || Object.keys(collected.fields).length > 0 ? 'Save or undo your changes first, then decide.' : null;
              }}
              onDone={(outcome) => (outcome === 'deleted' ? goBack() : onSorted())}
            />
          ) : null}
          <TaskSource task={task} />
          <PhotoReadingState taskId={task.id} />
        </View>

        {twoColumns ? (
          <View style={styles.columns}>
            <View style={[styles.column, styles.mainColumn]}>{main}</View>
            <View style={[styles.column, styles.sideColumn]}>{side}</View>
          </View>
        ) : (
          <View style={styles.column}>
            {main}
            {side}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: 1120,
  },
  flex: {
    flex: 1,
  },
  missing: {
    flex: 1,
    paddingHorizontal: Spacing.three + Spacing.one,
  },
  toast: {
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.two,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  barPadded: {
    paddingHorizontal: Spacing.three + Spacing.one,
  },
  barRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  scroll: {
    gap: Spacing.three,
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.six,
  },
  hero: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
  },
  parent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
  },
  kickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: 700,
    letterSpacing: -0.8,
    paddingVertical: 0,
  },
  sortNote: {
    alignSelf: 'flex-start',
  },
  top: {
    gap: Spacing.three - 4,
  },
  columns: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.four,
  },
  column: {
    gap: Spacing.four,
  },
  mainColumn: {
    flex: 1.35,
  },
  sideColumn: {
    flex: 1,
    gap: Spacing.three,
  },
  aiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  quadrant: {
    padding: Spacing.three - 4,
    borderRadius: Radius.md,
  },
  section: {
    gap: Spacing.two,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
