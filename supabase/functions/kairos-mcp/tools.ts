// kairos-mcp's tools (S-18, FR-008): what the owner's AI tools can do, kept free of I/O so they
// can be tested with fake dependencies. Reads return trimmed task rows (no change history);
// every write is one call of public.apply_agent_changes, so one tool call is one batch in the
// AI change log, undoable from AI activity. A tool acts as the owner.
import { McpServer } from 'npm:@modelcontextprotocol/server@2.6.0';
import { z } from 'npm:zod@4.6.7';

import { type RepeatSource, repeatCopy } from './repeat.ts';

/** At most this many tasks changed per call (also enforced by the database). */
export const MAX_WRITE = 50;
/** At most this many tasks per read. */
export const MAX_READ = 100;

/** The task columns tools read. */
export type TaskRow = RepeatSource & {
  completed_at: string | null;
  captured_at: string;
  board_status: string;
  follow_up_on: string | null;
};

export const TASK_COLUMNS =
  'id,title,raw_input,notes,due_date,due_time,start_date,start_time,duration_minutes,list_id,tag_ids,project_id,parent_id,' +
  'important,urgent,keywords,checklist,reminders,waiting_for,follow_up_on,board_status,repeat_rule,repeat_from,' +
  'completed_at,captured_at,field_source';

/** The columns of list and day-plan reads: without notes (S-15), which only tasks read by id carry. */
export const TASK_LIST_COLUMNS = TASK_COLUMNS.replace(',notes,', ',');

export type ListFilter = {
  listId?: string;
  projectId?: string;
  tagId?: string;
  parentId?: string;
  dueFrom?: string;
  dueTo?: string;
  status: 'open' | 'completed' | 'all';
  offset: number;
  limit: number;
};

export type Named = { id: string; name: string };

/** An attachment as tools see it (S-15): never its file path, a link or its contents. */
export type AttachmentSummary = { task_id: string; name: string; mime_type: string; size_bytes: number };
export type Containers = { lists: (Named & { folder_id: string | null })[]; folders: Named[]; tags: Named[]; projects: Named[] };

export type DayPlanData = {
  plan: { task_order: string[]; pins: Record<string, string>; approved_at: string | null; day_off: boolean } | null;
  meetings: { title: string | null; starts_at: string; ends_at: string }[];
  settings: Record<string, unknown> | null;
  tasks: TaskRow[];
};

export type AgentChange = {
  op: 'create' | 'update' | 'complete' | 'delete';
  task_id: string;
  fields?: Record<string, unknown>;
  repeat_copy?: unknown;
};
export type ApplyResult = { batch_id: string; tasks: TaskRow[]; changes: number; skipped: { task_id: string; op: string; reason: string }[] };

export type ToolDeps = {
  /** Today (YYYY-MM-DD) in the owner's time zone. */
  today(): Promise<string>;
  listTasks(filter: ListFilter): Promise<TaskRow[]>;
  tasksByIds(ids: string[]): Promise<TaskRow[]>;
  /** The live attachments of these tasks, in one read: names, types and sizes only (S-15). */
  attachmentsFor(taskIds: string[]): Promise<AttachmentSummary[]>;
  searchTaskIds(query: string, includeCompleted: boolean, limit: number): Promise<string[]>;
  containers(): Promise<Containers>;
  dayPlan(date: string, includeOverdue: boolean): Promise<DayPlanData>;
  /** public.apply_agent_changes for this owner and tool. */
  apply(changes: AgentChange[]): Promise<ApplyResult>;
  /** Hands created tasks to the AI sort (best effort; never throws). */
  sortCreated(ids: string[]): void;
  newId(): string;
};

/** A refusal shown to the AI tool as the tool's error. */
export class ToolError extends Error {}

// --- Output ---------------------------------------------------------------------------------

/** A task as tools see it: what the owner works with, not the sync bookkeeping. */
export function publicTask(t: TaskRow) {
  return {
    id: t.id,
    title: t.title,
    due_date: t.due_date,
    due_time: t.due_time,
    start_date: t.start_date,
    start_time: t.start_time,
    duration_minutes: t.duration_minutes,
    important: t.important,
    urgent: t.urgent,
    list_id: t.list_id,
    tag_ids: t.tag_ids ?? [],
    project_id: t.project_id,
    parent_id: t.parent_id,
    keywords: t.keywords ?? [],
    checklist: t.checklist ?? [],
    waiting_for: t.waiting_for,
    follow_up_on: t.follow_up_on,
    board_status: t.board_status,
    repeats: t.repeat_rule !== null,
    completed_at: t.completed_at,
    captured_at: t.captured_at,
  };
}

/** The most note characters each search_tasks result carries; get_task gives the whole text. */
export const SEARCH_NOTES_MAX = 2000;

/** A task with its notes and attachment names (S-15), for get_task and search_tasks (notes cut to notesMax). */
export function detailedTask(t: TaskRow, attachments: AttachmentSummary[], notesMax = Infinity) {
  const notes = t.notes ?? '';
  return {
    ...publicTask(t),
    notes: notes.length > notesMax ? notes.slice(0, notesMax) : notes,
    ...(notes.length > notesMax ? { notes_truncated: true } : {}),
    attachments: attachments
      .filter((a) => a.task_id === t.id)
      .map((a) => ({ name: a.name, mime_type: a.mime_type, size_bytes: Number(a.size_bytes) })),
  };
}

// --- Input ----------------------------------------------------------------------------------

const id = z.guid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'a time as HH:MM');

/** Task fields a tool may set: the same as the database allows (AGENT_FIELDS), minus repeats and reminders. */
const taskFields = {
  title: z.string().trim().min(1).max(500).optional(),
  due_date: day.nullable().optional().describe('Due day (YYYY-MM-DD); null clears it (and its time).'),
  due_time: time.nullable().optional().describe('Due time (HH:MM, owner\'s time zone); needs a due date.'),
  start_date: day.nullable().optional().describe('The day to work on it (time-blocking).'),
  start_time: time.nullable().optional().describe('Start time on start_date: the day plan keeps it fixed there.'),
  duration_minutes: z.int().min(1).max(1440).nullable().optional(),
  important: z.boolean().nullable().optional().describe('Eisenhower importance; null = not marked.'),
  urgent: z.boolean().nullable().optional().describe('Eisenhower urgency; null = decided by the due date.'),
  list_id: id.nullable().optional().describe('A list from list_containers; null = Inbox.'),
  tag_ids: z.array(id).max(50).optional(),
  project_id: id.nullable().optional(),
  parent_id: id.nullable().optional().describe('Makes it a subtask of that task.'),
  keywords: z.array(z.string().max(100)).max(50).optional(),
  checklist: z.array(z.object({ text: z.string().min(1).max(500), done: z.boolean() })).max(100).optional(),
  board_status: z.enum(['todo', 'doing']).optional(),
  waiting_for: z.string().max(200).nullable().optional().describe('Who the owner is waiting on; null ends waiting.'),
  follow_up_on: day.nullable().optional().describe('When to follow up with waiting_for.'),
  notes: z
    .string()
    .max(20000)
    .optional()
    .describe('The task\'s notes, plain text (links allowed), replacing what is there; send the whole text. The replaced text stays in the task\'s note history.'),
};

const createSchema = z.object({
  tasks: z
    .array(z.object({ ...taskFields, title: z.string().trim().min(1).max(500) }))
    .min(1)
    .max(MAX_WRITE),
});
const updateSchema = z.object({
  changes: z
    .array(z.object({ task_id: id, fields: z.object(taskFields).refine((f) => Object.keys(f).length > 0, 'fields must not be empty') }))
    .min(1)
    .max(MAX_WRITE),
});
const idsSchema = z.object({ task_ids: z.array(id).min(1).max(MAX_WRITE) });

const listSchema = z.object({
  status: z.enum(['open', 'completed', 'all']).default('open'),
  list_id: id.optional(),
  project_id: id.optional(),
  tag_id: id.optional(),
  parent_id: id.optional().describe('Only the subtasks of this task.'),
  due_from: day.optional(),
  due_to: day.optional(),
  limit: z.int().min(1).max(MAX_READ).default(50),
  cursor: z.string().regex(/^\d+$/).optional().describe('next_cursor from the previous page.'),
});
const searchSchema = z.object({
  query: z.string().trim().min(2).max(200),
  include_completed: z.boolean().default(false),
  limit: z.int().min(1).max(MAX_READ).default(50),
});
const getSchema = z.object({ task_id: id });
const dayPlanSchema = z.object({ date: day.optional().describe("Defaults to today in the owner's time zone.") });

// --- Handlers -------------------------------------------------------------------------------

export async function listTasks(deps: ToolDeps, args: z.infer<typeof listSchema>) {
  const offset = args.cursor ? Number(args.cursor) : 0;
  const rows = await deps.listTasks({
    listId: args.list_id,
    projectId: args.project_id,
    tagId: args.tag_id,
    parentId: args.parent_id,
    dueFrom: args.due_from,
    dueTo: args.due_to,
    status: args.status,
    offset,
    limit: args.limit + 1,
  });
  const page = rows.slice(0, args.limit);
  return { tasks: page.map(publicTask), next_cursor: rows.length > args.limit ? String(offset + args.limit) : null };
}

export async function searchTasks(deps: ToolDeps, args: z.infer<typeof searchSchema>) {
  const ids = await deps.searchTaskIds(args.query, args.include_completed, args.limit);
  const [found, attachments] = await Promise.all([deps.tasksByIds(ids), deps.attachmentsFor(ids)]);
  const rows = new Map(found.map((t) => [t.id, t]));
  return { tasks: ids.flatMap((i) => (rows.has(i) ? [detailedTask(rows.get(i)!, attachments, SEARCH_NOTES_MAX)] : [])) };
}

export async function getTask(deps: ToolDeps, args: z.infer<typeof getSchema>) {
  const [task] = await deps.tasksByIds([args.task_id]);
  if (!task) throw new ToolError(`No task ${args.task_id}.`);
  const [subtasks, attachments] = await Promise.all([
    deps.listTasks({ parentId: task.id, status: 'all', offset: 0, limit: MAX_READ }),
    deps.attachmentsFor([task.id]),
  ]);
  return { task: detailedTask(task, attachments), subtasks: subtasks.map(publicTask) };
}

export async function dayPlan(deps: ToolDeps, args: z.infer<typeof dayPlanSchema>) {
  const today = await deps.today();
  const date = args.date ?? today;
  const data = await deps.dayPlan(date, date === today);
  return {
    date,
    approved_order: data.plan?.task_order ?? [],
    pinned_times: data.plan?.pins ?? {},
    approved_at: data.plan?.approved_at ?? null,
    day_off: data.plan?.day_off ?? false,
    meetings: data.meetings,
    work_hours: data.settings,
    tasks: data.tasks.map(publicTask),
    note:
      'The app builds the time slots on the device from these. To place a task, set its start_date/start_time ' +
      '(and duration_minutes) with update_tasks; the owner approves the plan in the app.',
  };
}

function writeResult(result: ApplyResult, notes: string[] = []) {
  return {
    batch_id: result.batch_id,
    changed: result.tasks.map(publicTask),
    changes_logged: result.changes,
    skipped: result.skipped,
    notes: [...notes, 'Logged in Kairos AI activity under this tool; the owner can undo it.'],
  };
}

export async function createTasks(deps: ToolDeps, args: z.infer<typeof createSchema>) {
  const changes: AgentChange[] = args.tasks.map((fields) => ({ op: 'create', task_id: deps.newId(), fields }));
  const result = await deps.apply(changes);
  deps.sortCreated(changes.map((c) => c.task_id));
  return writeResult(result, ['Saved; the AI sort fills the list, tags and priority left empty, without changing what you set.']);
}

export async function updateTasks(deps: ToolDeps, args: z.infer<typeof updateSchema>) {
  return writeResult(await deps.apply(args.changes.map((c) => ({ op: 'update', task_id: c.task_id, fields: c.fields }))));
}

export async function completeTasks(deps: ToolDeps, args: z.infer<typeof idsSchema>) {
  const ids = [...new Set(args.task_ids)];
  const today = await deps.today();
  const rows = new Map((await deps.tasksByIds(ids)).map((t) => [t.id, t]));
  const notes: string[] = [];
  const changes: AgentChange[] = ids.map((taskId) => {
    const task = rows.get(taskId);
    const copy = task && !task.completed_at ? repeatCopy(task, today, deps.newId()) : null;
    if (copy && 'ended' in copy) notes.push(`"${task!.title}" repeated, but its series has ended: no next copy.`);
    return copy && !('ended' in copy) ? { op: 'complete', task_id: taskId, repeat_copy: copy } : { op: 'complete', task_id: taskId };
  });
  return writeResult(await deps.apply(changes), notes);
}

export async function deleteTasks(deps: ToolDeps, args: z.infer<typeof idsSchema>) {
  return writeResult(await deps.apply([...new Set(args.task_ids)].map((taskId) => ({ op: 'delete', task_id: taskId }))), [
    'Deleted with their subtasks; Undo in AI activity brings them back.',
  ]);
}

// --- Server ---------------------------------------------------------------------------------

type Content = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** Runs a handler and turns its answer (or refusal) into a tool result. */
export async function run<A>(deps: ToolDeps, handler: (deps: ToolDeps, args: A) => Promise<unknown>, args: A): Promise<Content> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await handler(deps, args)) }] };
  } catch (error) {
    const message = error instanceof ToolError ? error.message : `Kairos could not do that: ${error instanceof Error ? error.message : String(error)}`;
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

const ACTS_AS_OWNER =
  'Changes act as the owner (they may change what the owner set), are logged in Kairos AI activity under this tool ' +
  `and can be undone there. At most ${MAX_WRITE} tasks per call; any refusal changes nothing.`;

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };

/** One tool: its MCP registration and the handler behind it, shared by kairos-mcp and task-chat. */
export type ToolSpec = {
  name: string;
  title: string;
  description: string;
  /** The input schema; parse a tool call's arguments with it before calling `handler`. */
  schema: z.ZodObject;
  // deno-lint-ignore no-explicit-any
  handler: (deps: ToolDeps, args: any) => Promise<unknown>;
  /** Whether the tool changes data (through deps.apply). */
  writes: boolean;
  annotations: Annotations;
};

function spec<S extends z.ZodObject>(s: Omit<ToolSpec, 'schema' | 'handler'> & { schema: S; handler: (deps: ToolDeps, args: z.infer<S>) => Promise<unknown> }): ToolSpec {
  return s;
}

const read: Annotations = { readOnlyHint: true, openWorldHint: false };

/** The tools, in the order MCP clients list them. */
export const TOOL_SPECS = {
  list_tasks: spec({
    name: 'list_tasks',
    title: 'List tasks',
    description:
      `The owner's tasks, filtered by status (default open), list, project, tag, parent or due-date range; at most ${MAX_READ} a page, ` +
      'earliest due first (undated last). Pass next_cursor to get the next page.',
    schema: listSchema,
    handler: listTasks,
    writes: false,
    annotations: read,
  }),
  search_tasks: spec({
    name: 'search_tasks',
    title: 'Search tasks',
    description:
      'Finds tasks whose title, capture text, notes, keywords, checklist, attachment names, tags or list contain every word of the ' +
      'query as a word start (case and accents ignored); title matches first. Open tasks only unless include_completed. ' +
      'Each task comes with its notes (the first 2,000 characters; notes_truncated marks a longer note, which get_task gives in full) ' +
      'and its attachments (name, type and size only: their contents and links are not available).',
    schema: searchSchema,
    handler: searchTasks,
    writes: false,
    annotations: read,
  }),
  get_task: spec({
    name: 'get_task',
    title: 'Get a task',
    description:
      'One task with its notes, checklist, attachments and subtasks. Attachments are names, types and sizes only: their contents and links are not available.',
    schema: getSchema,
    handler: getTask,
    writes: false,
    annotations: read,
  }),
  list_containers: spec({
    name: 'list_containers',
    title: 'List lists, folders, tags and projects',
    description: 'Ids and names of the owner\'s lists (with folder), folders, tags and projects, to file tasks with. Tools cannot change these.',
    schema: z.object({}),
    handler: async (d) => await d.containers(),
    writes: false,
    annotations: read,
  }),
  day_plan: spec({
    name: 'day_plan',
    title: "A day's plan",
    description:
      "What the day plan is built from: the owner's approved order and pinned times, meetings, work hours, and the open tasks " +
      'due or starting that day (today also includes overdue ones). The app computes the time slots itself.',
    schema: dayPlanSchema,
    handler: dayPlan,
    writes: false,
    annotations: read,
  }),
  create_tasks: spec({
    name: 'create_tasks',
    title: 'Create tasks',
    description: `Creates tasks (title required). Fields left empty are filled by Kairos's AI sort. ${ACTS_AS_OWNER}`,
    schema: createSchema,
    handler: createTasks,
    writes: true,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }),
  update_tasks: spec({
    name: 'update_tasks',
    title: 'Update or schedule tasks',
    description:
      'Changes task fields, including scheduling: due_date/due_time, start_date/start_time and duration_minutes (a task with a start ' +
      `time is kept at that time in the day plan). Send only the fields to change. ${ACTS_AS_OWNER}`,
    schema: updateSchema,
    handler: updateTasks,
    writes: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }),
  complete_tasks: spec({
    name: 'complete_tasks',
    title: 'Complete tasks',
    description: `Marks tasks done. A repeating task gets its next copy, as in the app; a running timer stops. ${ACTS_AS_OWNER}`,
    schema: idsSchema,
    handler: completeTasks,
    writes: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }),
  delete_tasks: spec({
    name: 'delete_tasks',
    title: 'Delete tasks',
    description: `Deletes tasks and their subtasks (Undo in AI activity brings them back). ${ACTS_AS_OWNER}`,
    schema: idsSchema,
    handler: deleteTasks,
    writes: true,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }),
} satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof TOOL_SPECS;

/** A fresh MCP server for one request (Edge Functions are stateless). */
export function buildServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'kairos', version: '1.0.0' });
  for (const s of Object.values(TOOL_SPECS) as ToolSpec[]) {
    server.registerTool(
      s.name,
      { title: s.title, description: s.description, inputSchema: s.schema, annotations: s.annotations },
      (args: unknown) => run(deps, s.handler, args),
    );
  }
  return server;
}
