// Sync engine: every edit is written to the device store first, then sent to the server's
// apply_changes; a change leaves the outbox only after the server confirmed it. After a
// successful send each entity is fetched: only rows changed since the last fetch, plus a full
// fetch when there is no cursor yet or the last one is a day old. One sync runs at a time;
// failures keep everything queued and retry with back-off. A change the server rejects for
// its data is moved to a quarantine the owner sees (never dropped), so it cannot block the
// rest of the queue. No network or storage code here: both are injected, so the guarantees
// are unit-tested.
import { estimateInForce } from '@/lib/day-plan';
import { type DayPlan, type DayPlanFields, dayPlanId } from '@/lib/day-plans';
import { buildEstimateIndex, estimateFor } from '@/lib/estimates';
import { type MeetingNote, type MeetingNoteFields, pasteStartedAt, type RereadItem } from '@/lib/meeting-notes';
import type { Meeting, MeetingFields, MeetingSource } from '@/lib/meetings';
import type { PlanDay } from '@/lib/plan-days';
import type { Postponement } from '@/lib/postponements';
import { type Goal, type GoalFields, isActive, type Project, type ProjectFields, projectOf } from '@/lib/projects';
import { activePromise, type ReadyByShare, type SharedRange } from '@/lib/ready-by';
import type { ReportTakeaway } from '@/lib/report-takeaways';
import { type WeeklyReview, type WeeklyReviewFields, weeklyReviewId } from '@/lib/weekly-reviews';
import {
  archiveSchedule,
  canCheckIn,
  editSchedule,
  type Habit,
  type HabitCheckin,
  habitCheckinId,
  type HabitFields,
  habitName,
  MAX_COUNT,
  MAX_TARGET,
  retargetSchedule,
  type ScheduleShape,
  unarchiveSchedule,
  withTodayTarget,
} from '@/lib/habits';
import { type SettingFields, type Settings, settingsOf } from '@/lib/settings';
import type { Declined } from '@/lib/ai-preview';
import { acceptedValue, type AiChange, canUndo, isCreated, KEEP_FIELD, MERGE_FIELD, suggestionFresh, withDeletedSubtasks } from '@/lib/ai-changes';
import { type Ignore, parseCapture } from '@/lib/capture-parser';
import { photoCaptureTitle, photosToRead } from '@/lib/photo-capture';
import { ATTACHMENT_NAME_MAX, type AttachmentFields, type TaskAttachment } from '@/lib/attachments';
import { emptyRows, ENTITIES, ENTITY_NAMES, type EntityRows } from '@/lib/entities';
import type { FetchState, LocalStore, QuarantinedChange } from '@/lib/local-store-core';
import { type Folder, type FolderFields, type List, type ListFields, listKey } from '@/lib/lists';
import {
  type Change,
  type EntityDef,
  type EntityName,
  mergeRows,
  overlay,
  type Pending,
  type Source,
  type SyncRow,
} from '@/lib/sync-model';
import type { Tag, TagFields } from '@/lib/tags';
import { keepGap, nextDue, parseRepeat } from '@/lib/recurrence';
import { idSet, isCurrentTask, localDay, type PendingTask, type Task, type TaskFields, waitingName } from '@/lib/tasks';
import { type WeekPlan, type WeekPlanFields, weekPlanOf } from '@/lib/week-plans';
import { cappedEnd, elapsedMinutes, entryMinutes, openTimer, runMinutes, TIMER_CAP_MINUTES, type TimeEntry, timeSpent } from '@/lib/time-entries';
import { randomUuid } from '@/lib/uuid';
import { defaultFollowUp, waitingFields } from '@/lib/waiting';

/** What completing a task did besides completing it (S-10 repeats). */
export type CompleteResult = {
  /** The next copy of a repeating task, created with the completion. */
  spawnedId?: string;
  /** Its due date. */
  nextDue?: string;
  /** Copies (open) of the task's live subtasks this device holds, under the next copy; the server adds any others. */
  subtaskIds?: string[];
  /** The task repeated, but its series has ended (past "Ends on"). */
  ended?: boolean;
  /** Minutes on the task's stopped timer runs, after this completion stopped its timer (S-19); set when > 0. */
  timerMinutes?: number;
  /** The run this completion stopped had passed 4 hours, so it counts as 4 hours. */
  timerCapped?: boolean;
};

/** Fields a repeat copy takes over with the source that set them (the AI's sorting stays the AI's). */
const SORTED_FIELDS = ['list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes'] as const;

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; network: boolean; message: string; /** HTTP status when the server answered. */ status?: number };

/**
 * Statuses that mean "this server or session is not ready", not "this change is bad": retry,
 * don't quarantine. 402 is Supabase Free's over-quota restriction: every request fails until the
 * quota refills, so quarantining would park every capture.
 */
const TRANSIENT_STATUSES = new Set([401, 402, 403, 404, 408, 429]);

/** The server refused the data itself (e.g. a constraint), so resending it as-is fails forever. */
function isDataRejection(result: { network: boolean; status?: number }): boolean {
  const { status } = result;
  return !result.network && status !== undefined && status >= 400 && status < 500 && !TRANSIENT_STATUSES.has(status);
}

/** A full fetch at least this often keeps the device copy honest (e.g. rows that left the window). */
export const FULL_FETCH_EVERY_MS = 24 * 60 * 60 * 1000;

export type QuarantinedSummary = { changeId: string; taskId: string; title: string; isCapture: boolean; error: string };

/** Rows from a fetch, and the newest server `updated_at` among them (null when none). */
export type Fetched<T> = { rows: T[]; newest: string | null };

export type SyncApi = {
  /** True when a usable (unexpired) session for this owner exists; false waits like offline. */
  hasSession(ownerId: string): Promise<boolean>;
  /** Applies the changes; resolves with the affected rows per entity as the server now has them. */
  applyChanges(changes: Change[]): Promise<ApiResult<Partial<EntityRows>>>;
  /**
   * With `since` null: the entity's full window (see EntityDef.fullFetchFilters). Otherwise
   * every row changed since then (the API re-reads a few minutes before it, for rows that
   * committed late).
   */
  fetchRows<E extends EntityName>(entity: E, since: string | null, now: Date): Promise<ApiResult<Fetched<EntityRows[E][number]>>>;
  /**
   * Asks the server to sort these new captures with AI (S-04). Resolves true when the run
   * finished (some tasks may have changed), false on any failure: the server's sweep catches
   * tasks a failed request missed, so the device never retries. Optional: absent in tests.
   */
  sortTasks?(taskIds: string[]): Promise<boolean>;
  /**
   * "Sort with AI" on the owner's request (S-04): sorts these tasks again even if they were
   * sorted before, in batches, and says how it went. Optional: absent in tests.
   */
  sortNow?(taskIds: string[]): Promise<SortOutcome>;
  /**
   * Asks the server to read a pasted meeting note now (S-12). True when it ran; any failure
   * leaves it to the 10-minute sweep, so the device never retries. Optional: absent in tests.
   */
  processNote?(noteId: string): Promise<boolean>;
  /**
   * Asks the server to read a captured photo now (S-14), by its attachment's id. True when it
   * ran; any failure leaves it to the 5-minute sweep, so the device never retries. Optional:
   * absent in tests.
   */
  readPhoto?(attachmentId: string): Promise<boolean>;
};

/** How an on-request AI sort went. */
/** `busy`: tasks another sort run was already working on (not sorted by this one). */
export type SortOutcome = { ok: true; sorted: number; failed: number; busy: number } | { ok: false; message: string };

export type SyncState = 'idle' | 'syncing' | 'offline' | 'failing';

export type SyncEngineState = {
  loaded: boolean;
  /** Open tasks and those completed or deleted in the last 7 days: what the screens show. */
  tasks: PendingTask[];
  /** All tasks the device keeps, including a year of completed tasks with logged time (S-19), for estimates. */
  taskHistory: PendingTask[];
  folders: Pending<Folder>[];
  lists: Pending<List>[];
  tags: Pending<Tag>[];
  /** Projects and goals (S-25), completed ones included. */
  projects: Pending<Project>[];
  goals: Pending<Goal>[];
  /** The AI change log (S-04): applied changes and suggestions. */
  aiChanges: Pending<AiChange>[];
  /** The owner's hours (S-05), defaults until stored. */
  settings: Settings;
  meetings: Pending<Meeting>[];
  dayPlans: Pending<DayPlan>[];
  /** Due-date slips (S-06), server-written. */
  postponements: Pending<Postponement>[];
  /** The owner's last week-plan approval (S-09), null before the first. */
  weekPlan: Pending<WeekPlan> | null;
  /** Meetings read from Wispr or pasted (S-12). */
  meetingNotes: Pending<MeetingNote>[];
  /** Timer runs and "how long did this take?" answers (S-19). */
  timeEntries: Pending<TimeEntry>[];
  /** Closed days with the streak (S-22), server-written. */
  planDays: Pending<PlanDay>[];
  /** Ready-by dates the owner shared (S-20). */
  readyByShares: Pending<ReadyByShare>[];
  /** AI takeaways on Reports (S-26), written by the server. */
  reportTakeaways: Pending<ReportTakeaway>[];
  /** Weekly reviews (S-27): the server's summaries, and when the owner opened and finished each. */
  weeklyReviews: Pending<WeeklyReview>[];
  /** Files attached to tasks (S-15), removed ones included (for Undo); see `attachmentsOf`. */
  attachments: Pending<TaskAttachment>[];
  /** Habits (S-24), deleted ones included (for Undo); see `activeHabits`. */
  habits: Pending<Habit>[];
  /** Habit check-ins (S-24): one row per habit and day. */
  habitCheckins: Pending<HabitCheckin>[];
  pendingCount: number;
  /** Edit time of the oldest unsynced change. */
  oldestPendingAt: string | null;
  syncState: SyncState;
  lastError: string | null;
  lastSyncedAt: string | null;
  /** Changes the server rejected; they wait for the owner's Retry or Discard. */
  quarantined: QuarantinedSummary[];
};

/** Back-off between retries while changes are pending: 5 s, 30 s, 2 min, then every 2 min. */
export const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

export type SyncEngineDeps = {
  ownerId: string;
  store: LocalStore;
  api: SyncApi;
  now?: () => Date;
  newId?: () => string;
};

export type SyncEngine = ReturnType<typeof createSyncEngine>;

/** Where a capture goes: a list (null = Inbox), extra tags, a parent (it is then a subtask). */
export type CaptureInto = {
  listId?: string | null;
  tagIds?: string[];
  parentId?: string | null;
  /** The project it joins (S-25). */
  projectId?: string | null;
  /** Fields the owner chose by removing AI preview chips (S-04): saved as theirs, so the AI leaves them. */
  declined?: Declined;
  /**
   * Dates, reminders and repeat the owner picked in the date picker (due_date, due_time, start,
   * duration, reminders, repeat_rule, repeat_from): theirs like typed words. A date written in
   * the text wins over the whole pick.
   */
  picked?: Record<string, unknown>;
};

type VisibleRows = { [E in EntityName]: Pending<EntityRows[E][number]>[] };

/** What a capture's date picker may set. */
const PICKED_FIELDS = new Set(['due_date', 'due_time', 'start_date', 'start_time', 'duration_minutes', 'reminders', 'repeat_rule', 'repeat_from']);

/** Every entity's rows with the queued changes applied. */
function overlayAll(rows: EntityRows, outbox: Change[]): VisibleRows {
  const visible = {} as Record<EntityName, unknown>;
  for (const entity of ENTITY_NAMES) {
    visible[entity] = overlay(ENTITIES[entity] as unknown as EntityDef<SyncRow>, rows[entity] as SyncRow[], outbox);
  }
  return visible as VisibleRows;
}

const emptyFetchState = () =>
  Object.fromEntries(ENTITY_NAMES.map((e) => [e, { cursor: null, fullFetchedAt: null }])) as Record<EntityName, FetchState>;

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : Date.parse(b) > Date.parse(a) ? b : a);

/** Most changes sent in one request. */
export const SEND_BATCH = 100;

export function createSyncEngine({ ownerId, store, api, now = () => new Date(), newId = () => randomUuid() }: SyncEngineDeps) {
  let rows: EntityRows = emptyRows();
  let fetchState: Record<EntityName, FetchState> = emptyFetchState();
  let outbox: Change[] = [];
  let quarantine: QuarantinedChange[] = [];
  let syncState: SyncState = 'idle';
  let lastError: string | null = null;
  let lastSyncedAt: string | null = null;
  let loaded = false;
  let stopped = false;

  let inFlight: Promise<void> | null = null;
  let rerun = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEditMs = 0;
  /** A fetch failed: retry it even when nothing is queued. */
  let needsRefetch = false;

  const listeners = new Set<() => void>();
  let visible: VisibleRows = overlayAll(rows, []);
  let state: SyncEngineState = compute();

  /** The tasks screens show: older completed tasks with logged time are history only. */
  function currentTasks(all: PendingTask[]): PendingTask[] {
    const at = now();
    return all.every((t) => isCurrentTask(t, at)) ? all : all.filter((t) => isCurrentTask(t, at));
  }

  /** Tasks as screens and planners see them: marked when their project is active. `visible` stays as stored. */
  function withProjects({ task: all, project: projects }: VisibleRows): PendingTask[] {
    if (!projects.some(isActive)) return all;
    const taskById = new Map<string, Task>(all.map((t) => [t.id, t]));
    const projectById = new Map(projects.map((p) => [p.id, p]));
    return all.map((task) => {
      const project = projectOf(task, taskById, projectById);
      return project && isActive(project) ? { ...task, inActiveProject: true } : task;
    });
  }

  function compute(): SyncEngineState {
    visible = overlayAll(rows, outbox);
    const tasks = withProjects(visible);
    return {
      loaded,
      tasks: currentTasks(tasks),
      taskHistory: tasks,
      folders: visible.folder,
      lists: visible.list,
      tags: visible.tag,
      projects: visible.project,
      goals: visible.goal,
      aiChanges: visible.ai_change,
      settings: settingsOf(visible.setting, ownerId),
      meetings: visible.meeting,
      dayPlans: visible.day_plan,
      postponements: visible.postponement,
      weekPlan: weekPlanOf(visible.week_plan),
      meetingNotes: visible.meeting_note,
      timeEntries: visible.time_entry,
      planDays: visible.plan_day,
      readyByShares: visible.ready_by_share,
      reportTakeaways: visible.report_takeaway,
      weeklyReviews: visible.weekly_review,
      attachments: visible.task_attachment,
      habits: visible.habit,
      habitCheckins: visible.habit_checkin,
      pendingCount: outbox.length,
      oldestPendingAt: outbox[0]?.edited_at ?? null,
      syncState,
      lastError,
      lastSyncedAt,
      quarantined: quarantine.map(({ change, error }) => {
        const title =
          typeof change.fields.title === 'string'
            ? change.fields.title
            : typeof change.fields.name === 'string'
              ? change.fields.name
              : undefined;
        const isCapture = change.entity === 'task' && title !== undefined && change.fields.captured_at !== undefined;
        const known = change.entity === 'task' ? rows.task.find((t) => t.id === change.row_id) : undefined;
        return { changeId: change.id, taskId: change.row_id, title: title ?? known?.title ?? 'A task', isCapture, error };
      }),
    };
  }

  function emit() {
    state = compute();
    for (const listener of listeners) listener();
  }

  const ready: Promise<void> = (async () => {
    try {
      const stored = await store.loadState(ownerId);
      rows = stored.rows;
      fetchState = stored.fetch;
      outbox = stored.outbox;
      quarantine = stored.quarantine;
      // Never stamp a new edit before one already queued, even if the clock moved back.
      for (const c of [...outbox, ...quarantine.map((q) => q.change)]) {
        lastEditMs = Math.max(lastEditMs, Date.parse(c.edited_at) || 0);
      }
      lastSyncedAt = stored.lastSyncedAt;
      lastError = stored.lastError;
      if (lastError) syncState = 'failing';
    } catch (error) {
      syncState = 'failing';
      lastError = `Can't read tasks stored on this device: ${messageOf(error)}`;
    } finally {
      loaded = true;
      emit();
    }
  })();

  /**
   * Device time of an edit: strictly increasing on this device, and later than the stamps on
   * the fields it changes, so a clock that moved back can't make the server or the overlay
   * ignore a real new edit. Call after `ready`.
   */
  function editTime(entity: EntityName, rowId: string, fieldNames: string[]): string {
    let floor = lastEditMs;
    const row: SyncRow | undefined = (visible[entity] as SyncRow[]).find((r) => r.id === rowId);
    for (const name of fieldNames) {
      const stamp = row?.fieldEditedAt[name];
      if (stamp) floor = Math.max(floor, Date.parse(stamp) || 0);
    }
    const ms = Math.max(now().getTime(), floor + 1);
    lastEditMs = ms;
    return new Date(ms).toISOString();
  }

  /** The last share being saved; the next one waits for it. */
  let sharing: Promise<unknown> = Promise.resolve();

  /** Stamps and stores one edit. `fields` may depend on the edit time (e.g. completed_at). */
  async function enqueue(
    entity: EntityName,
    rowId: string,
    fields: Record<string, unknown> | ((editedAt: string) => Record<string, unknown>),
    names: string[] = typeof fields === 'function' ? [] : Object.keys(fields),
    source: Source = 'owner',
  ): Promise<void> {
    await ready;
    const editedAt = editTime(entity, rowId, names);
    const change: Change = {
      id: newId(),
      entity,
      row_id: rowId,
      edited_at: editedAt,
      source,
      fields: typeof fields === 'function' ? fields(editedAt) : fields,
    };
    await store.appendChange(ownerId, change); // durable before it shows or syncs
    outbox = [...outbox, change];
    emit();
    void sync();
  }

  type EditSpec = {
    entity: EntityName;
    rowId: string;
    fields: Record<string, unknown> | ((editedAt: string) => Record<string, unknown>);
    names?: string[];
    source?: Source;
  };

  /** Several edits stored together, shown and sent as one step (a repeat copy with its completion). */
  async function enqueueMany(specs: EditSpec[]): Promise<void> {
    await ready;
    const changes: Change[] = [];
    for (const spec of specs) {
      const names = spec.names ?? (typeof spec.fields === 'function' ? [] : Object.keys(spec.fields));
      const editedAt = editTime(spec.entity, spec.rowId, names);
      const change: Change = {
        id: newId(),
        entity: spec.entity,
        row_id: spec.rowId,
        edited_at: editedAt,
        source: spec.source ?? 'owner',
        fields: typeof spec.fields === 'function' ? spec.fields(editedAt) : spec.fields,
      };
      await store.appendChange(ownerId, change); // durable before it shows or syncs
      changes.push(change);
    }
    outbox = [...outbox, ...changes];
    emit();
    void sync();
  }

  /**
   * The edits that create the next copy of a completed repeating task (and of its open subtasks),
   * or why there is none. Nothing when it has no rule or a live copy already exists (completed,
   * reopened, completed again).
   */
  function nextCopy(original: Task): { specs: EditSpec[]; result: CompleteResult } {
    const rule = parseRepeat(original.repeatRule);
    if (!rule || original.dueDate === null) return { specs: [], result: {} };
    if (visible.task.some((t) => t.repeatOf === original.id && !t.deletedAt)) return { specs: [], result: {} };
    const today = localDay(now());
    const due = nextDue(rule, { due: original.dueDate, today, completedOn: today, from: original.repeatFrom });
    if (due === null) return { specs: [], result: { ended: true } };

    const shift = (day: string | null) => keepGap(day, original.dueDate, due);
    const specs: EditSpec[] = [];
    const copyOf = (source: Task, id: string, fields: TaskFields) => {
      const owner: TaskFields = {
        title: source.title,
        raw_input: source.rawInput,
        ...fields,
        repeat_of: source.id,
      };
      if (source.dueTime && owner.due_date) owner.due_time = source.dueTime;
      if (source.startDate && owner.due_date) {
        const start = shift(source.startDate);
        if (start) {
          owner.start_date = start;
          if (source.startTime) owner.start_time = source.startTime;
        }
      }
      if (source.notes) owner.notes = source.notes;
      if (source.checklist.length > 0) owner.checklist = source.checklist.map((item) => ({ ...item, done: false }));
      if (owner.due_date && source.reminders.length > 0) owner.reminders = source.reminders;
      // Still waiting on the same person, with a fresh default follow-up; the count starts over (S-11).
      if (source.waitingFor) {
        owner.waiting_for = source.waitingFor;
        owner.follow_up_on = defaultFollowUp(today, owner.due_date ?? null);
      }
      const ai: TaskFields = {};
      for (const field of SORTED_FIELDS) {
        const value = { list_id: source.listId, tag_ids: source.tagIds, keywords: source.keywords, important: source.important, urgent: source.urgent, duration_minutes: source.durationMinutes }[field];
        if (value === null || (Array.isArray(value) && value.length === 0)) continue;
        (source.fieldSource[field] === 'ai' ? ai : owner)[field] = value as never;
      }
      specs.push({
        entity: 'task',
        rowId: id,
        fields: (editedAt) => ({ ...owner, captured_at: editedAt }),
        names: [...Object.keys(owner), 'captured_at'],
      });
      if (Object.keys(ai).length > 0) specs.push({ entity: 'task', rowId: id, fields: ai, source: 'ai' });
    };

    const spawnedId = newId();
    copyOf(original, spawnedId, {
      due_date: due,
      repeat_rule: original.repeatRule,
      repeat_from: original.repeatFrom,
      ...(original.parentId ? { parent_id: original.parentId } : {}),
      // The next copy stays in the project; its subtask copies follow it, so they carry none.
      ...(original.projectId ? { project_id: original.projectId } : {}),
    });
    const parentSpecs = specs.length;
    const subtaskIds: string[] = [];
    for (const sub of visible.task) {
      if (sub.parentId !== original.id || sub.id === original.id || sub.deletedAt) continue;
      if (visible.task.some((t) => t.repeatOf === sub.id && !t.deletedAt)) continue;
      const id = newId();
      subtaskIds.push(id);
      copyOf(sub, id, { parent_id: spawnedId, ...(sub.dueDate ? { due_date: shift(sub.dueDate) ?? sub.dueDate } : {}) });
    }
    // Subtask copies go first: when the copy itself arrives, the server adds copies of the live
    // subtasks this device no longer holds (completed over 7 days ago), skipping these.
    return { specs: [...specs.slice(parentSpecs), ...specs.slice(0, parentSpecs)], result: { spawnedId, nextDue: due, subtaskIds } };
  }

  function clearRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry() {
    clearRetry();
    if (stopped || (outbox.length === 0 && !needsRefetch)) return;
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void sync();
    }, delay);
  }

  async function fail(result: { network: boolean; message: string }) {
    if (result.network) {
      syncState = 'offline';
    } else {
      syncState = 'failing';
      lastError = result.message;
      await store.setSyncStatus(ownerId, { lastError }).catch(() => undefined);
    }
    emit();
    scheduleRetry();
  }

  /**
   * The server confirmed these changes. Its copy of the affected rows goes into the device
   * copy (stored first), and only then do the changes leave the outbox, so a row is never in
   * neither place, even if the fetch that follows fails.
   */
  async function confirmSent(changes: Change[], returned: Partial<EntityRows>) {
    const at = now().toISOString();
    for (const entity of ENTITY_NAMES) {
      const incoming = returned[entity] ?? [];
      if (incoming.length === 0) continue;
      const merged = mergeRows(rows[entity] as SyncRow[], incoming as SyncRow[]);
      await store.saveRows(ownerId, entity, merged as EntityRows[typeof entity], at);
      rows = { ...rows, [entity]: merged };
      lastSyncedAt = at;
    }
    const ids = changes.map((c) => c.id);
    await store.removeChanges(ownerId, ids);
    const drop = new Set(ids);
    outbox = outbox.filter((c) => !drop.has(c.id)); // keeps changes appended meanwhile
    emit();
    requestSort(changes);
    requestProcess(changes);
    requestPhotoReading(changes);
  }

  /**
   * Photos to read now on the server (S-14): their readings were queued when their rows
   * arrived. Have each read right away (fire and forget), then sync again to bring the result
   * down. The task was saved before any AI step; a failure only waits for the server's sweep.
   */
  function requestPhotoReading(sent: Change[]) {
    if (!api.readPhoto) return;
    for (const id of photosToRead(sent)) {
      void api
        .readPhoto(id)
        .catch(() => false)
        .then((ran) => {
          if (ran && !stopped) void sync();
        });
    }
  }

  /**
   * Pasted meeting notes now on the server: have them read right away (fire and forget), then
   * sync again to bring their tasks down. The note was saved before any AI step; a failure only
   * waits for the server's sweep.
   */
  function requestProcess(sent: Change[]) {
    if (!api.processNote) return;
    const pasted = sent.filter((c) => c.entity === 'meeting_note' && c.fields.origin === 'paste').map((c) => c.row_id);
    for (const id of new Set(pasted)) {
      void api
        .processNote(id)
        .catch(() => false)
        .then((ran) => {
          if (ran && !stopped) void sync();
        });
    }
  }

  /**
   * New captures now on the server: have the AI sort them right away (fire and forget), then
   * sync again to bring the result down. A capture is saved before any AI step, and an AI
   * failure only delays sorting until the server's 5-minute sweep.
   */
  function requestSort(sent: Change[]) {
    if (!api.sortTasks) return;
    // A repeat copy is already sorted (the server marks it so): no AI call for it.
    const captured = sent
      .filter((c) => c.entity === 'task' && c.source === 'owner' && 'captured_at' in c.fields && !('repeat_of' in c.fields))
      .map((c) => c.row_id);
    if (captured.length === 0) return;
    void api
      .sortTasks(captured)
      .catch(() => false)
      .then((ran) => {
        if (ran && !stopped) void sync();
      });
  }

  /**
   * Sends a rejected batch one change at a time, in order. Accepted changes leave the outbox;
   * each refused one moves to the quarantine. Stops at the first network/transient failure
   * and returns it, leaving the rest queued.
   */
  async function sendOneByOne(batch: Change[]): Promise<{ network: boolean; message: string } | null> {
    for (const change of batch) {
      if (stopped) return null;
      const result = await api.applyChanges([change]);
      if (result.ok) {
        await confirmSent([change], result.data ?? {});
      } else if (isDataRejection(result)) {
        const at = now().toISOString();
        await store.quarantineChange(ownerId, change.id, result.message, at);
        outbox = outbox.filter((c) => c.id !== change.id);
        quarantine = [...quarantine.filter((q) => q.change.id !== change.id), { change, error: result.message, at }];
        emit();
      } else {
        return result;
      }
    }
    return null;
  }

  /** Fetches one entity (full or changed rows) and stores it. False when the run must stop. */
  async function fetchEntity(entity: EntityName): Promise<boolean> {
    const at = now();
    const def = ENTITIES[entity];
    const { cursor, fullFetchedAt, columns } = fetchState[entity];
    const full =
      cursor === null ||
      fullFetchedAt === null ||
      columns !== def.columns || // rows stored by an older release lack the new fields
      at.getTime() - Date.parse(fullFetchedAt) >= FULL_FETCH_EVERY_MS;
    const fetched = await api.fetchRows(entity, full ? null : cursor, at);
    if (stopped) return false;
    if (!fetched.ok) {
      needsRefetch = true;
      await fail(fetched);
      return false;
    }
    // Signed out (or the session ended) while fetching: the reply came as anon, so it is
    // empty by RLS and must never replace the owner's stored rows.
    if (!(await api.hasSession(ownerId)) || stopped) {
      if (!stopped) await fail({ network: true, message: 'Waiting for sign-in to refresh' });
      return false;
    }
    const keep = def.keep as (row: SyncRow, now: Date) => boolean;
    const fetchedRows = fetched.data.rows as SyncRow[];
    const next = (full ? fetchedRows : mergeRows(rows[entity] as SyncRow[], fetchedRows)).filter((r) => keep(r, at));
    const nextFetch: FetchState = {
      cursor: full ? fetched.data.newest : later(cursor, fetched.data.newest),
      fullFetchedAt: full ? at.toISOString() : fullFetchedAt,
      columns: full ? def.columns : columns,
    };
    const syncedAt = at.toISOString();
    await store.saveRows(ownerId, entity, next as EntityRows[typeof entity], syncedAt, nextFetch);
    rows = { ...rows, [entity]: next };
    fetchState = { ...fetchState, [entity]: nextFetch };
    lastSyncedAt = syncedAt;
    return true;
  }

  async function runOnce(): Promise<void> {
    await ready;
    if (stopped) return;
    clearRetry();
    if (syncState !== 'failing') {
      syncState = 'syncing';
      emit();
    }
    try {
      if (!(await api.hasSession(ownerId))) {
        await fail({ network: true, message: 'Waiting for sign-in to refresh' });
        return;
      }
      if (stopped) return;

      // In order, at most SEND_BATCH changes per request, so a large backlog (an import, a long
      // time offline) never exceeds the request or statement timeout and blocks sync for good.
      // Every round removes its batch from the outbox (sent or set aside), so this ends.
      while (outbox.length > 0) {
        if (stopped) return;
        const batch = outbox.slice(0, SEND_BATCH);
        const sent = await api.applyChanges(batch);
        if (sent.ok) {
          await confirmSent(batch, sent.data ?? {});
        } else if (isDataRejection(sent)) {
          // The batch rolled back as a whole: find the change(s) the server refuses.
          const stuck = await sendOneByOne(batch);
          if (stuck) {
            await fail(stuck);
            return;
          }
        } else {
          await fail(sent);
          return;
        }
      }

      for (const entity of ENTITY_NAMES) {
        if (stopped || !(await fetchEntity(entity))) return;
      }
      needsRefetch = false;
      lastError = null;
      syncState = 'idle';
      attempt = 0;
      emit();
      if (outbox.length > 0) rerun = true;
    } catch (error) {
      await fail({ network: false, message: messageOf(error) });
    }
  }

  /** Sends pending changes and fetches. Concurrent calls share the run; one more follows if asked. */
  function sync(): Promise<void> {
    if (inFlight) {
      rerun = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        rerun = false;
        await runOnce();
      } while (rerun && !stopped && syncState === 'idle');
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  const task = (id: string, fields: TaskFields | ((editedAt: string) => TaskFields), names?: string[]) =>
    enqueue('task', id, fields, names);
  const folder = (id: string, fields: FolderFields | ((editedAt: string) => FolderFields), names?: string[]) =>
    enqueue('folder', id, fields, names);
  const list = (id: string, fields: ListFields | ((editedAt: string) => ListFields), names?: string[]) =>
    enqueue('list', id, fields, names);
  const tag = (id: string, fields: TagFields | ((editedAt: string) => TagFields), names?: string[]) =>
    enqueue('tag', id, fields, names);

  const project = (id: string, fields: ProjectFields | ((editedAt: string) => ProjectFields), names?: string[]) =>
    enqueue('project', id, fields, names);
  const goal = (id: string, fields: GoalFields | ((editedAt: string) => GoalFields), names?: string[]) =>
    enqueue('goal', id, fields, names);

  const setting = (fields: SettingFields) => enqueue('setting', ownerId, fields);
  const meeting = (id: string, fields: MeetingFields | ((editedAt: string) => MeetingFields), names?: string[]) =>
    enqueue('meeting', id, fields, names);

  const aiChange = (id: string, status: AiChange['status']) => enqueue('ai_change', id, { status });

  /**
   * Deletes a task and its subtasks (subtasks first, so no device shows an orphan in between).
   * Resolves with the subtasks' ids, for Undo.
   */
  async function removeTask(id: string): Promise<string[]> {
    await ready;
    const children = visible.task.filter((t) => t.parentId === id && t.id !== id && !t.deletedAt).map((t) => t.id);
    for (const child of children) await task(child, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']);
    await task(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']);
    return children;
  }

  /** Open and recently completed tasks pointing at a list (deleted tasks are left alone). */
  const taskIdsIn = (listId: string) => visible.task.filter((t) => t.listId === listId && !t.deletedAt).map((t) => t.id);

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready,
    sync,
    /** Retry now: rejected changes go back to the front of the queue, and the back-off restarts. */
    async retry() {
      await ready;
      if (quarantine.length > 0) {
        await store.releaseQuarantine(ownerId);
        const queued = new Set(outbox.map((c) => c.id));
        outbox = [...quarantine.map((q) => q.change).filter((c) => !queued.has(c.id)), ...outbox];
        quarantine = [];
        emit();
      }
      attempt = 0;
      return sync();
    },
    /** Deletes a rejected change from this device for good (the owner chose Discard). */
    async discard(changeId: string) {
      await ready;
      await store.discardQuarantined(ownerId, changeId);
      quarantine = quarantine.filter((q) => q.change.id !== changeId);
      emit();
    },
    stop() {
      stopped = true;
      clearRetry();
    },

    /**
     * Saves a one-line capture, into `listId` (null = Inbox) unless a `~list` in the text names
     * another, with `tagIds` plus any `#tag` written, under `parentId` when it is a subtask. A
     * `#tag` that names no tag creates one, queued before the task so the server knows it first.
     * Resolves with the task id once stored on the device, or null for blank input.
     */
    async capture(
      text: string,
      ignored: Ignore[] = [],
      { listId = null, tagIds = [], parentId = null, projectId = null, declined = {}, picked }: CaptureInto = {},
    ): Promise<string | null> {
      if (!text.trim()) return null;
      await ready;
      const created = new Map<string, string>(); // new tag name key -> id
      for (const t of parseCapture(text, new Date(), ignored, visible.list, visible.tag).tags) {
        if (t.id !== null) continue;
        const id = newId();
        await tag(id, { name: t.name });
        created.set(listKey(t.name), id);
      }
      const taskId = newId();
      await task(taskId, (editedAt) => {
        const parsed = parseCapture(text, new Date(editedAt), ignored, visible.list, visible.tag);
        const allTags = idSet([...parsed.tags.map((t) => t.id ?? created.get(listKey(t.name))), ...tagIds]);
        // Only what the owner wrote is sent: a field left empty gets no "set by the owner" stamp,
        // so the AI (S-04) may still fill it.
        const fields: TaskFields = { title: parsed.title, raw_input: parsed.rawInput, captured_at: editedAt };
        if (parsed.dueDate !== null) fields.due_date = parsed.dueDate;
        if (parsed.dueTime !== null) fields.due_time = parsed.dueTime;
        if (parsed.important !== null) fields.important = parsed.important;
        if (parsed.urgent !== null) fields.urgent = parsed.urgent;
        // Repeats and reminders written in the text are the owner's (S-10).
        if (parsed.repeatRule !== null) fields.repeat_rule = parsed.repeatRule;
        if (parsed.reminders.length > 0) fields.reminders = parsed.reminders;
        // So is who it waits on (S-11), with the default follow-up when none is written.
        if (parsed.waitingFor !== null) {
          fields.waiting_for = parsed.waitingFor;
          fields.follow_up_on = parsed.followUpOn ?? defaultFollowUp(localDay(new Date(editedAt)), parsed.dueDate);
        }
        const target = parsed.listId ?? listId;
        if (target !== null) fields.list_id = target;
        if (allTags.length > 0) fields.tag_ids = allTags;
        if (parentId !== null) fields.parent_id = parentId;
        if (projectId !== null) fields.project_id = projectId;
        if (picked && parsed.dueDate === null) {
          for (const [field, value] of Object.entries(picked)) {
            if (PICKED_FIELDS.has(field) && !(field in fields)) (fields as Record<string, unknown>)[field] = value;
          }
        }
        // What the text sets wins over a removed preview chip.
        for (const [field, value] of Object.entries(declined) as [keyof Declined, Declined[keyof Declined]][]) {
          if (!(field in fields)) (fields as Record<string, unknown>)[field] = value;
        }
        return fields;
      });
      return taskId;
    },
    /**
     * Saves a photo capture (S-14) like any capture, on the device first: titled with the note,
     * or "Photo from 23 Dec" when nothing was typed, marked as a photo capture, into `listId`
     * (null = Inbox). The note is kept as typed (no date or list parsing): the reading may still
     * replace the title while it is untouched. The photo is attached after, by the upload queue.
     * Resolves with the task id once stored on the device.
     */
    async capturePhoto(note: string, { listId = null, tagIds = [], projectId = null }: Omit<CaptureInto, 'parentId' | 'declined'> = {}): Promise<string> {
      await ready;
      const taskId = newId();
      await task(taskId, (editedAt) => {
        const title = photoCaptureTitle(note, new Date(editedAt));
        const fields: TaskFields = { title, raw_input: title, captured_at: editedAt, capture_kind: 'photo' };
        if (listId !== null) fields.list_id = listId;
        if (tagIds.length > 0) fields.tag_ids = idSet(tagIds);
        if (projectId !== null) fields.project_id = projectId;
        return fields;
      });
      return taskId;
    },
    update: (id: string, fields: TaskFields) => task(id, fields),
    // Reopening also puts the task back in To do (S-08), so it never reappears in Doing by surprise.
    // Completing a repeating task also creates its next copy (S-10), stored with the completion
    // (copy first: if the app stops in between, completing again finds the copy and adds none).
    async complete(id: string, done: boolean): Promise<CompleteResult> {
      if (!done) {
        await task(id, { completed_at: null, board_status: 'todo' });
        return {};
      }
      await ready;
      const original = visible.task.find((t) => t.id === id);
      const completing = original !== undefined && !original.completedAt && !original.deletedAt;
      const { specs, result } = completing ? nextCopy(original) : { specs: [], result: {} as CompleteResult };
      // Completing stops a timer running on the task or one of its subtasks (S-19), in the same
      // step, so the toast can offer the timer total. A run past 4 hours ends at the 4-hour mark.
      const open = completing ? openTimer(visible.time_entry) : null;
      const openTask = open ? visible.task.find((t) => t.id === open.taskId) : undefined;
      let closed: TimeEntry | null = null;
      if (open && (open.taskId === id || openTask?.parentId === id)) {
        const at = now();
        const capped = elapsedMinutes(open, at) > TIMER_CAP_MINUTES;
        closed = { ...open, endedAt: cappedEnd(open, at.toISOString()) };
        specs.push({ entity: 'time_entry', rowId: open.id, fields: { ended_at: closed.endedAt } });
        if (capped && open.taskId === id) result.timerCapped = true;
      }
      if (completing) {
        const entries = closed ? visible.time_entry.map((e) => (e.id === closed.id ? closed : e)) : visible.time_entry;
        const minutes = timeSpent(id, entries);
        if (minutes > 0) result.timerMinutes = minutes;
      }
      // The length it would have been planned with (S-26), from the history before this completion;
      // a task's own timer never counts towards its own estimate.
      const snapshot: TaskFields = {};
      if (completing) {
        const { minutes, source } = estimateInForce(original, estimateFor(original, buildEstimateIndex(visible.task, visible.time_entry)));
        snapshot.completed_estimate_minutes = minutes;
        snapshot.completed_estimate_source = source;
      }
      await enqueueMany([
        ...specs,
        {
          entity: 'task',
          rowId: id,
          fields: (editedAt) => ({ completed_at: editedAt, ...snapshot }),
          names: ['completed_at', ...Object.keys(snapshot)],
        },
      ]);
      return result;
    },
    /**
     * Deletes a task and its subtasks (subtasks first, so no device shows an orphan in between).
     * Resolves with the subtasks' ids, for Undo.
     */
    remove: removeTask,
    /** Undoes `remove`: the task first, then the subtasks it deleted. */
    async restore(id: string, subtaskIds: string[] = []): Promise<void> {
      await task(id, { deleted_at: null });
      for (const child of subtaskIds) await task(child, { deleted_at: null });
    },

    /** Creates a folder; resolves with its id. */
    async createFolder(name: string): Promise<string> {
      const id = newId();
      await folder(id, { name });
      return id;
    },
    renameFolder: (id: string, name: string) => folder(id, { name }),
    /** Deletes a folder; its lists stay, outside any folder. Resolves with those lists' ids, for Undo. */
    async removeFolder(id: string): Promise<string[]> {
      await ready;
      const listIds = visible.list.filter((l) => l.folderId === id && !l.deletedAt).map((l) => l.id);
      for (const listId of listIds) await list(listId, { folder_id: null });
      await folder(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']);
      return listIds;
    },
    async restoreFolder(id: string, listIds: string[]): Promise<void> {
      await folder(id, { deleted_at: null });
      for (const listId of listIds) await list(listId, { folder_id: id });
    },

    /** Creates a list (in a folder, or none); resolves with its id. */
    async createList(name: string, folderId: string | null = null): Promise<string> {
      const id = newId();
      await list(id, folderId ? { name, folder_id: folderId } : { name });
      return id;
    },
    updateList: (id: string, fields: ListFields) => list(id, fields),
    /**
     * Deletes a list: its tasks move to the Inbox first (so none points at a deleted list on
     * another device), then the list. Resolves with the moved tasks' ids, for Undo.
     */
    async removeList(id: string): Promise<string[]> {
      await ready;
      const taskIds = taskIdsIn(id);
      for (const taskId of taskIds) await task(taskId, { list_id: null });
      await list(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']);
      return taskIds;
    },
    async restoreList(id: string, taskIds: string[]): Promise<void> {
      await list(id, { deleted_at: null });
      for (const taskId of taskIds) await task(taskId, { list_id: id });
    },

    /** Creates a project (S-25); resolves with its id. */
    async createProject({ name, goalId, deadlineOn }: { name: string; goalId?: string | null; deadlineOn?: string | null }): Promise<string> {
      const id = newId();
      await project(id, (editedAt) => ({
        name,
        started_at: editedAt,
        ...(goalId ? { goal_id: goalId } : {}),
        ...(deadlineOn ? { deadline_on: deadlineOn } : {}),
      }));
      return id;
    },
    updateProject: (id: string, fields: Pick<ProjectFields, 'name' | 'goal_id' | 'deadline_on'>) => project(id, fields),
    /** Completes a project; its tasks stay as they are. */
    completeProject: (id: string) => project(id, (editedAt) => ({ completed_at: editedAt }), ['completed_at']),
    /** Undoes `completeProject`, as if it never happened: the stalled clock goes on. */
    undoCompleteProject: (id: string) => project(id, { completed_at: null }),
    /** Opens a completed project again; its stalled clock starts over. */
    reopenProject: (id: string) =>
      project(id, (editedAt) => ({ completed_at: null, started_at: editedAt }), ['completed_at', 'started_at']),
    /**
     * Deletes a project: its tasks show none, but keep the link (as with tags), so Undo is one
     * change and also covers completed tasks this device no longer holds.
     */
    removeProject: (id: string) => project(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restoreProject: (id: string) => project(id, { deleted_at: null }),
    /** Puts tasks in projects (null = none), in one step. For Undo, pass where each one was. */
    linkTasks: (links: { taskId: string; projectId: string | null }[]) =>
      enqueueMany(links.map(({ taskId, projectId }) => ({ entity: 'task', rowId: taskId, fields: { project_id: projectId } }))),

    /** Creates a goal (S-25); resolves with its id. */
    async createGoal({ name, targetOn }: { name: string; targetOn?: string | null }): Promise<string> {
      const id = newId();
      await goal(id, targetOn ? { name, target_on: targetOn } : { name });
      return id;
    },
    updateGoal: (id: string, fields: Pick<GoalFields, 'name' | 'target_on'>) => goal(id, fields),
    /** Completes a goal; its projects stay as they are. */
    completeGoal: (id: string) => goal(id, (editedAt) => ({ completed_at: editedAt }), ['completed_at']),
    reopenGoal: (id: string) => goal(id, { completed_at: null }),
    /** Deletes a goal; its projects keep the link, as with `removeProject`. */
    removeGoal: (id: string) => goal(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restoreGoal: (id: string) => goal(id, { deleted_at: null }),

    /** Sets the owner's work day and best hours (S-05). */
    setHours: (fields: SettingFields) => setting(fields),

    /** Adds a meeting to a day; resolves with its id. */
    async addMeeting(m: { planDate: string; startsAt: string; endsAt: string; title?: string; source?: MeetingSource }): Promise<string> {
      const id = newId();
      await meeting(id, {
        plan_date: m.planDate,
        starts_at: m.startsAt,
        ends_at: m.endsAt,
        title: m.title ?? '',
        source: m.source ?? 'owner',
      });
      return id;
    },
    updateMeeting: (id: string, fields: MeetingFields) => meeting(id, fields),
    removeMeeting: (id: string) => meeting(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restoreMeeting: (id: string) => meeting(id, { deleted_at: null }),

    /**
     * Saves pasted meeting notes (S-12) like any capture: on the device first, then synced; the
     * server reads their action items once it has them. Resolves with the note's id.
     */
    async pasteNote(note: { title?: string; day: string; text: string }): Promise<string> {
      await ready;
      const id = newId();
      const fields: MeetingNoteFields = { origin: 'paste', started_at: pasteStartedAt(note.day, now()), summary: note.text };
      if (note.title?.trim()) fields.title = note.title.trim();
      await enqueue('meeting_note', id, fields);
      return id;
    },

    /**
     * Adds items the owner ticked in "Re-read meeting" as their own tasks, linked to the note
     * (S-12). Someone else's item waits on that person with the usual follow-up. The owner chose
     * these, so they are not AI changes. Resolves with the new task ids.
     */
    async addMeetingTasks(noteId: string, items: RereadItem[]): Promise<string[]> {
      await ready;
      const ids: string[] = [];
      for (const item of items) {
        const id = newId();
        ids.push(id);
        await task(id, (editedAt) => rereadTaskFields(item, noteId, editedAt, localDay(new Date(editedAt))));
      }
      return ids;
    },

    /**
     * Starts a timer on a task (S-19). One timer at a time: a timer running on another task is
     * stopped first, in the same step. Nothing happens when this task's timer already runs.
     * Resolves with the stopped run, for the "Stopped <title> · 25m" toast.
     */
    async startTimer(taskId: string): Promise<{ stopped?: { taskId: string; minutes: number } }> {
      await ready;
      const open = openTimer(visible.time_entry);
      if (open?.taskId === taskId) return {};
      const at = now().toISOString();
      const specs: EditSpec[] = [];
      let stopped: { taskId: string; minutes: number } | undefined;
      if (open) {
        const end = cappedEnd(open, at);
        specs.push({ entity: 'time_entry', rowId: open.id, fields: { ended_at: end } });
        stopped = { taskId: open.taskId, minutes: runMinutes({ ...open, endedAt: end }) };
      }
      specs.push({ entity: 'time_entry', rowId: newId(), fields: { task_id: taskId, kind: 'timer', started_at: at } });
      await enqueueMany(specs);
      return stopped ? { stopped } : {};
    },
    /**
     * Stops the running timer. `id`: the run the owner meant; nothing happens when that run is no
     * longer the running one (a sync brought a newer run in). `realMinutes`: the real time the
     * owner entered for a run over the 4-hour cap. Resolves with what was stopped, or null.
     */
    async stopTimer(opts: { id?: string; realMinutes?: number } = {}): Promise<{ taskId: string; minutes: number } | null> {
      await ready;
      const open = openTimer(visible.time_entry);
      if (!open || (opts.id !== undefined && open.id !== opts.id)) return null;
      const at = now().toISOString();
      const real = opts.realMinutes === undefined ? null : entryMinutes(opts.realMinutes);
      // Without the real time, a run past 4 hours ends at the 4-hour mark (as on completion).
      const end = real === null ? cappedEnd(open, at) : at;
      await enqueue('time_entry', open.id, real === null ? { ended_at: end } : { ended_at: end, minutes: real });
      return { taskId: open.taskId, minutes: runMinutes({ ...open, endedAt: end, minutes: real }) };
    },
    /** Records how long a task took (an answer). False when the minutes are not 1–1440. */
    async logTime(taskId: string, minutes: number): Promise<boolean> {
      await ready;
      const value = entryMinutes(minutes);
      if (value === null) return false;
      await enqueue('time_entry', newId(), { task_id: taskId, kind: 'answer', started_at: now().toISOString(), minutes: value });
      return true;
    },

    /**
     * Records a ready-by range as shared (S-20): its late end becomes the task's promise. Copying
     * the same dates again (e.g. in the other language) is the same promise, so nothing is written
     * and `created` is false.
     */
    shareReadyBy(taskId: string, range: SharedRange): Promise<{ id: string; created: boolean }> {
      // One at a time, so two quick taps see each other's promise.
      const share = sharing.then(async () => {
        await ready;
        const current = activePromise(taskId, visible.ready_by_share);
        if (current && current.earlyOn === range.early && current.lateOn === range.late) return { id: current.id, created: false };
        const id = newId();
        await enqueue('ready_by_share', id, {
          task_id: taskId,
          early_on: range.early,
          late_on: range.late,
          confidence: range.confidence,
          shared_at: now().toISOString(),
        });
        return { id, created: true };
      });
      sharing = share.catch(() => undefined);
      return share;
    },
    /** "Not shared": the promise no longer counts; the one shared before it, if any, does again. */
    withdrawShare: (id: string) => enqueue('ready_by_share', id, { withdrawn_at: now().toISOString() }),

    /**
     * Links a file already uploaded to the bucket to a task (S-15): upload first, then this row,
     * so no device sees a row whose file is missing. Returns the row's id.
     */
    async addAttachment(fields: AttachmentFields, id: string = newId()): Promise<string> {
      await enqueue('task_attachment', id, { ...fields, name: fields.name.trim().slice(0, ATTACHMENT_NAME_MAX) });
      return id;
    },
    /** Remove (true) or Undo (false) on an attachment; the file stays until the purge job. */
    setAttachmentRemoved: (id: string, removed: boolean) =>
      enqueue('task_attachment', id, { removed_at: removed ? now().toISOString() : null }),

    /** Stores the owner's choices for a day's plan (one row per day, the same id on every device). */
    saveDayPlan: (planDate: string, fields: DayPlanFields) =>
      enqueue('day_plan', dayPlanId(ownerId, planDate), { plan_date: planDate, ...fields }),

    /** Stores the owner's week-plan approval (S-09; one row per owner, its id is the owner id). */
    saveWeekPlan: (fields: WeekPlanFields) => enqueue('week_plan', ownerId, fields),

    /**
     * Stamps when the owner opened or finished a week's review (S-27; one row per week, the same
     * id on every device and the server). Each is set once: a later write never moves it.
     */
    saveWeeklyReview: (weekStart: string, fields: Pick<WeeklyReviewFields, 'opened_at' | 'finished_at'>) =>
      enqueue('weekly_review', weeklyReviewId(ownerId, weekStart), { week_start: weekStart, ...fields }),

    /**
     * Creates a habit (S-24) whose schedule starts today. Resolves with its id, or null when the
     * name is empty.
     */
    async createHabit(input: { name: string; schedule: ScheduleShape; target?: number; reminderTime?: string | null }): Promise<string | null> {
      const name = habitName(input.name);
      if (!name) return null;
      const id = newId();
      const target = Math.min(MAX_TARGET, Math.max(1, Math.round(input.target ?? 1)));
      const fields: HabitFields = {
        name,
        schedules: editSchedule({ schedules: [] }, withTodayTarget({ schedules: [], target }, input.schedule, localDay(now())), localDay(now())),
        target,
      };
      if (input.reminderTime) fields.reminder_time = input.reminderTime;
      await enqueue('habit', id, fields);
      return id;
    },
    /**
     * Renames a habit, or sets its target, reminder time or order. A new target applies from
     * today: the past keeps the target it had.
     */
    async updateHabit(id: string, fields: Pick<HabitFields, 'name' | 'target' | 'reminder_time' | 'sort_order'>): Promise<void> {
      const { name, ...rest } = fields;
      const clean: HabitFields = name === undefined || habitName(name) === null ? rest : { ...rest, name: habitName(name) as string };
      if (clean.target !== undefined) {
        await ready;
        const habit = visible.habit.find((h) => h.id === id);
        const target = Number.isInteger(clean.target) && clean.target >= 1 && clean.target <= MAX_TARGET ? clean.target : null;
        if (target === null) delete clean.target;
        else if (habit) {
          const schedules = retargetSchedule(habit, target, localDay(now()));
          if (schedules !== habit.schedules) clean.schedules = schedules;
        }
      }
      if (Object.keys(clean).length > 0) await enqueue('habit', id, clean);
    },
    /** Sets a habit's schedule from today; the past keeps the schedule it had. */
    async setHabitSchedule(id: string, schedule: ScheduleShape): Promise<void> {
      await ready;
      const habit = visible.habit.find((h) => h.id === id);
      if (!habit) return;
      const today = localDay(now());
      const schedules = editSchedule(habit, withTodayTarget(habit, schedule, today), today);
      if (schedules !== habit.schedules) await enqueue('habit', id, { schedules });
    },
    /** Archives (true) or brings back (false) a habit, from today. */
    async setHabitArchived(id: string, archived: boolean): Promise<void> {
      await ready;
      const habit = visible.habit.find((h) => h.id === id);
      if (!habit) return;
      const today = localDay(now());
      const schedules = archived ? archiveSchedule(habit, today) : unarchiveSchedule(habit, today);
      if (schedules !== habit.schedules) await enqueue('habit', id, { schedules });
    },
    /** Deletes (true) or restores (false) a habit; its history stays. */
    setHabitDeleted: (id: string, deleted: boolean) =>
      enqueue('habit', id, (editedAt) => ({ deleted_at: deleted ? editedAt : null }), ['deleted_at']),
    /**
     * Sets a habit's check-in count for a day (0 undoes it): today or up to 7 days back, from the
     * habit's start. Resolves false when that day can't be changed.
     */
    async setHabitCount(habitId: string, day: string, count: number): Promise<boolean> {
      await ready;
      const habit = visible.habit.find((h) => h.id === habitId);
      if (!habit || !canCheckIn(habit, day, localDay(now()))) return false;
      const value = Math.min(MAX_COUNT, Math.max(0, Math.round(count)));
      await enqueue('habit_checkin', habitCheckinId(ownerId, habitId, day), { habit_id: habitId, day, count: value });
      return true;
    },

    /** Creates a tag; resolves with its id. */
    async createTag(name: string, colour: string | null = null): Promise<string> {
      const id = newId();
      await tag(id, colour ? { name, colour } : { name });
      return id;
    },
    updateTag: (id: string, fields: TagFields) => tag(id, fields),

    /**
     * Saves an import from TickTick (S-03, see ticktick-import.ts): new folders, lists, tags and
     * tasks, in the plan's order (parents before subtasks), as the owner's own edits, so the AI
     * leaves every field the import set. A task keeps the capture time the import gives it (when it
     * was made in TickTick), else it is captured now; an `update` row only edits a task already
     * there (a repeat or reminders an earlier import missed). Stored on the
     * device in steps of SEND_BATCH before anything syncs, like any capture.
     */
    async importRows(rows: { entity: 'folder' | 'list' | 'tag' | 'task'; id: string; fields: Record<string, unknown>; update?: unknown }[]): Promise<void> {
      for (let i = 0; i < rows.length; i += SEND_BATCH) {
        await enqueueMany(
          rows.slice(i, i + SEND_BATCH).map((row) =>
            // An edit to a task an earlier import added: only its fields, as an ordinary edit.
            row.entity === 'task' && !row.update
              ? {
                entity: 'task',
                rowId: row.id,
                // An imported task keeps the time it was made elsewhere; without one it is captured now.
                fields: (editedAt: string) => ({ ...row.fields, captured_at: row.fields.captured_at ?? editedAt }),
                names: [...new Set([...Object.keys(row.fields), 'captured_at'])],
              }
              : { entity: row.entity, rowId: row.id, fields: row.fields },
          ),
        );
      }
    },
    /** Deletes a tag: it stops showing on every task (their tag sets are left as they are), so Undo is one change. */
    removeTag: (id: string) => tag(id, (editedAt) => ({ deleted_at: editedAt }), ['deleted_at']),
    restoreTag: (id: string) => tag(id, { deleted_at: null }),

    /**
     * Undoes AI changes: each field goes back to its before value as the owner's edit (so the AI
     * leaves it alone from then on), and the log row is marked undone. A field changed since
     * (the task no longer shows the AI's value) is left as it is and reported in `changedSince`.
     * A task the AI created (S-12, field 'created') is deleted, as the owner's edit, unless the
     * owner has worked on it since (then it is "changed since"); its other AI fields need no undo
     * then. `deletedTaskIds`: the tasks deleted, for a restore. Undoing a task an AI tool deleted
     * (S-18) also brings back the subtasks the same call deleted with it.
     */
    async undoAi(requested: string[]): Promise<{ undone: string[]; changedSince: string[]; deletedTaskIds: string[] }> {
      await ready;
      const changeIds = withDeletedSubtasks(requested, visible.ai_change, visible.task);
      const undone: string[] = [];
      const changedSince: string[] = [];
      const byTask = new Map<string, Record<string, unknown>>();
      const deleted = new Set<string>();
      for (const id of changeIds) {
        const change = visible.ai_change.find((c) => c.id === id);
        if (!change || change.kind !== 'applied' || change.status !== 'active') continue;
        const target = visible.task.find((t) => t.id === change.rowId);
        const hasSubtasks = visible.task.some((t) => t.parentId === change.rowId && t.id !== change.rowId && !t.deletedAt);
        if (!canUndo(change, target, hasSubtasks)) {
          changedSince.push(id);
          continue;
        }
        if (isCreated(change)) deleted.add(change.rowId);
        else byTask.set(change.rowId, { ...byTask.get(change.rowId), [change.field]: change.before });
        undone.push(id);
      }
      for (const [taskId, fields] of byTask) if (!deleted.has(taskId)) await task(taskId, fields as TaskFields);
      for (const taskId of deleted) await removeTask(taskId);
      const deletedTaskIds = [...deleted];
      for (const id of undone) await aiChange(id, 'undone');
      return { undone, changedSince, deletedTaskIds };
    },
    /**
     * Accepts a suggestion: its value becomes the owner's own. False when it is no longer open.
     * A meeting's "keep?" (S-12) is only marked accepted: the task stays as it is. A meeting's
     * "waiting for?" starts waiting for `person` (the owner's choice; default the AI's name)
     * with the manual follow-up rule; with no name there is nothing to accept.
     */
    async acceptSuggestion(changeId: string, person?: string): Promise<boolean> {
      await ready;
      const change = visible.ai_change.find((c) => c.id === changeId);
      if (!change || change.kind !== 'suggested' || change.status !== 'active') return false;
      // A duplicate is merged on the server only (merge-api.ts): accepting it here would write nothing.
      if (change.field === MERGE_FIELD) return false;
      const target = visible.task.find((t) => t.id === change.rowId);
      // The field moved on since the AI suggested this: accepting would undo that edit. The
      // server closes it as superseded; the device already hides it.
      if (!suggestionFresh(change, target)) return false;
      if (change.field === KEEP_FIELD) {
        // Nothing to write on the task.
      } else if (change.field === 'waiting_for') {
        const name = waitingName(person ?? change.after);
        if (name === null) return false;
        await task(change.rowId, waitingFields(name, localDay(now()), target!.dueDate));
      } else {
        await task(change.rowId, { [change.field]: acceptedValue(change, target!) } as TaskFields);
      }
      await aiChange(changeId, 'accepted');
      return true;
    },
    /**
     * "Delete" on a meeting's "keep?" (S-12): deletes the task as the owner's edit and closes the
     * suggestion. Resolves with the deleted subtasks' ids (for Undo), or null when it is no
     * longer open.
     */
    async deleteSuggestedTask(changeId: string): Promise<string[] | null> {
      await ready;
      const change = visible.ai_change.find((c) => c.id === changeId);
      if (!change || change.field !== KEEP_FIELD || change.kind !== 'suggested' || change.status !== 'active') return null;
      if (!suggestionFresh(change, visible.task.find((t) => t.id === change.rowId))) return null;
      const subtaskIds = await removeTask(change.rowId);
      await aiChange(changeId, 'accepted');
      return subtaskIds;
    },
    dismissSuggestion: (changeId: string) => aiChange(changeId, 'dismissed'),
    /** Dismisses every open suggestion on a task. */
    async dismissSuggestionsFor(taskId: string): Promise<void> {
      await ready;
      // Not a duplicate's "Same as …?": dismissing it means "Not the same" for good, so only its own button does.
      const open = visible.ai_change.filter(
        (c) => c.rowId === taskId && c.kind === 'suggested' && c.status === 'active' && c.field !== MERGE_FIELD,
      );
      for (const c of open) await aiChange(c.id, 'dismissed');
    },

    /**
     * "Sort with AI" for existing tasks: syncs first (the server only sorts what it has), asks
     * the server to sort them again, then syncs to bring the result down. Fields the owner set
     * stay as they are; every AI change is logged and can be undone.
     */
    async sortWithAi(taskIds: string[]): Promise<SortOutcome> {
      await ready;
      if (!api.sortNow) return { ok: false, message: 'AI sorting is not available here.' };
      await sync();
      // A run already in flight may have started before the latest edits: one more pass.
      const pending = () => visible.task.some((t) => t.pending && taskIds.includes(t.id));
      if (pending()) await sync();
      const onServer = new Set(visible.task.filter((t) => !t.pending && !t.deletedAt).map((t) => t.id));
      const ids = taskIds.filter((id) => onServer.has(id));
      if (ids.length === 0) {
        return { ok: false, message: syncState === 'idle' ? 'Nothing to sort.' : "Can't reach the server. Try again when online." };
      }
      const outcome = await api.sortNow(ids).catch((error: unknown): SortOutcome => ({ ok: false, message: messageOf(error) }));
      if (!stopped) await sync();
      return outcome;
    },
  };
}

/** The task "Re-read meeting" adds for one ticked item (S-12). */
export function rereadTaskFields(item: RereadItem, noteId: string, capturedAt: string, today: string): TaskFields {
  const quote = item.quote.trim();
  const fields: TaskFields = {
    title: item.title,
    raw_input: quote || item.title,
    captured_at: capturedAt,
    meeting_note_id: noteId,
  };
  if (quote) fields.source_quote = quote.slice(0, 500);
  if (item.dueDate) fields.due_date = item.dueDate;
  const person = item.owner === 'other' ? waitingName(item.people[0]) : null;
  if (person) Object.assign(fields, waitingFields(person, today, item.dueDate));
  return fields;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
