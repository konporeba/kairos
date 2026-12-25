// Import from TickTick (S-03, FR-019): reads a TickTick backup file (TickTick → Settings →
// Account → Backup & Restore → Generate backup, a CSV), keeps the active tasks, and plans the
// folders, lists, tags and tasks to create. What Kairos already has is matched by name (lists,
// folders, tags) or by title and due date (tasks), so importing twice does not double anything.
// Pure: the Import screen shows the plan first, and the sync engine saves it as the owner's own
// edits, so the AI never overwrites a list, date or priority that came from TickTick.
//
// Decided with the owner (roadmap S-03, 2026-12-15): completed history is not imported; TickTick
// "note" items are skipped (some hold credentials); the WORK MEETINGS list is off by default
// (meetings come from calendar screenshots, FR-035); notes stay notes, and `- [ ]` lines (or
// TickTick's ▫/▪ checklist items) become checklist items.
import { type Folder, type List, listKey } from '@/lib/lists';
import { marksFromPriority } from '@/lib/priority';
import { formatRepeat, parseRepeat } from '@/lib/recurrence';
import { MAX_DAYS_BEFORE, type Reminder, REMINDER_MINUTES, reminderSet, safeTimeZone } from '@/lib/reminders';
import { matchTag, type Tag } from '@/lib/tags';
import { NOTES_MAX, type Task } from '@/lib/tasks';

/** One row of the backup, as TickTick wrote it (only the columns Kairos reads). */
export type TickTickItem = {
  taskId: string | null;
  parentId: string | null;
  folder: string;
  list: string;
  title: string;
  /** TEXT, CHECKLIST or NOTE. */
  kind: string;
  tags: string[];
  content: string;
  startDate: string;
  dueDate: string;
  /** null when the backup has no "Is All Day" column. */
  allDay: boolean | null;
  timeZone: string;
  reminder: string;
  repeat: string;
  /** 0 none, 1 low, 3 medium, 5 high. */
  priority: number;
  /** 0 open, 1 completed, 2 archived. */
  status: number;
  /** "Created Time" as written, e.g. 2026-12-20T10:00:00+0000; '' when missing. */
  created: string;
};

export type TickTickBackup = {
  items: TickTickItem[];
  /** When the backup was made (its "Date:" line), as an ISO instant. */
  exportedAt?: string | null;
};

/** An instant as TickTick writes it (2026-12-20T10:00:00+0000, or a bare 2026-12-24+0000), as ISO. */
export function instantOf(value: string): string | null {
  const v = value.trim().replace(/^(\d{4}-\d{2}-\d{2})([+-]\d{4}|Z)?$/, '$1T00:00:00$2').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// --- Reading the file -------------------------------------------------------------------------

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
      continue;
    }
    if (c === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStarted = false;
    } else {
      field += c;
      fieldStarted = true;
    }
  }
  if (fieldStarted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const NOT_A_BACKUP = "This doesn't look like a TickTick backup. In TickTick, open Settings → Account → Backup & Restore and choose Generate backup, then pick that .csv file here.";

/**
 * The items of a TickTick backup. The file starts with a few lines about the export (date,
 * version, status codes); the table starts at the line naming the columns.
 */
export function readTickTickBackup(text: string): TickTickBackup | { error: string } {
  const rows = parseCsv(text);
  const at = rows.findIndex((r) => {
    const names = r.map((c) => c.trim().toLowerCase());
    return names.includes('title') && names.includes('list name');
  });
  if (at < 0) return { error: NOT_A_BACKUP };
  const header = rows[at].map((c) => c.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const cols = {
    folder: col('folder name'),
    list: col('list name'),
    title: col('title'),
    kind: col('kind'),
    tags: col('tags'),
    content: col('content'),
    start: col('start date'),
    due: col('due date'),
    reminder: col('reminder'),
    repeat: col('repeat'),
    priority: col('priority'),
    status: col('status'),
    timeZone: col('timezone'),
    allDay: col('is all day'),
    taskId: col('taskid'),
    parentId: col('parentid'),
    created: col('created time'),
  };
  const items: TickTickItem[] = [];
  for (const r of rows.slice(at + 1)) {
    if (r.every((c) => c.trim() === '')) continue;
    const get = (i: number) => (i >= 0 && i < r.length ? r[i] : '');
    const allDay = get(cols.allDay).trim().toLowerCase();
    items.push({
      taskId: get(cols.taskId).trim() || null,
      parentId: get(cols.parentId).trim() || null,
      folder: get(cols.folder).trim(),
      list: get(cols.list).trim(),
      title: get(cols.title).trim(),
      kind: get(cols.kind).trim().toUpperCase() || 'TEXT',
      tags: splitTags(get(cols.tags)),
      content: get(cols.content),
      startDate: get(cols.start).trim(),
      dueDate: get(cols.due).trim(),
      allDay: cols.allDay < 0 || allDay === '' ? null : allDay === 'true',
      timeZone: get(cols.timeZone).trim(),
      reminder: get(cols.reminder),
      repeat: get(cols.repeat),
      priority: Number(get(cols.priority).trim()) || 0,
      status: Number(get(cols.status).trim()) || 0,
      created: get(cols.created).trim(),
    });
  }
  const dated = rows.slice(0, at).flat().map((c) => /^\s*Date:\s*(\S+)/i.exec(c)?.[1]).find(Boolean);
  return { items, exportedAt: dated ? instantOf(dated) : null };
}

function splitTags(value: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(/[,，;]/)) {
    const name = raw.trim().replace(/^#/, '').trim();
    if (!name || seen.has(listKey(name))) continue;
    seen.add(listKey(name));
    out.push(name);
  }
  return out;
}

// --- Dates, reminders, repeats ----------------------------------------------------------------

function validZone(zone: string): string | null {
  if (!zone) return null;
  return safeTimeZone(zone) === zone ? zone : null;
}

type Moment = { day: string; time: string; ms: number };

/** A TickTick time ("2024-03-15T10:00:00+0000") as the day and time it was in `timeZone`. */
export function momentIn(value: string, timeZone: string): Moment | null {
  const v = value.trim();
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { day: v, time: '00:00', ms: Date.parse(`${v}T00:00:00Z`) };
  const ms = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { day: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}`, ms };
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export type When = Partial<{ due_date: string; due_time: string; start_date: string; start_time: string; duration_minutes: number }>;

/**
 * The task's dates. A single date (start = due) is the due date. A timed range within one day
 * (10:00–11:00) is due at its start with that duration, like a block in the calendar. A range
 * over several days starts on its first day and is due on its last.
 */
export function whenOf(item: Pick<TickTickItem, 'startDate' | 'dueDate' | 'allDay' | 'timeZone'>, fallbackZone: string): When {
  const zone = validZone(item.timeZone) ?? fallbackZone;
  const start = momentIn(item.startDate, zone);
  const due = momentIn(item.dueDate, zone) ?? start;
  if (!due) return {};
  const allDay = item.allDay ?? due.time === '00:00';
  const range = start !== null && start.ms < due.ms ? start : null;
  if (!range) return allDay ? { due_date: due.day } : { due_date: due.day, due_time: due.time };
  if (allDay) {
    // An all-day range ends at midnight after its last day.
    const last = due.time === '00:00' && due.day > range.day ? addDays(due.day, -1) : due.day;
    return last === range.day ? { due_date: last } : { start_date: range.day, due_date: last };
  }
  if (range.day === due.day) {
    const minutes = Math.round((due.ms - range.ms) / 60_000);
    return { due_date: range.day, due_time: range.time, ...(minutes > 0 && minutes <= 1440 ? { duration_minutes: minutes } : {}) };
  }
  return { start_date: range.day, start_time: range.time, due_date: due.day, due_time: due.time };
}

// One reminder: an ISO duration from the due moment ("-PT5M", "PT0S", "-P1DT15H0M0S"), with or
// without "TRIGGER:" before it; a cell may hold several, one per line.
const TRIGGER = /^(?:TRIGGER:)?(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * TickTick reminders ("TRIGGER:-PT15M", "TRIGGER:P0DT9H0M0S", …) as Kairos reminders: a
 * standard "N minutes before" when it is one, else "on the day / N days before at HH:mm".
 * Reminders after the due moment or more than 7 days before it are left out; at most 3.
 */
export function remindersOf(text: string, dueTime: string | null): Reminder[] {
  const out: Reminder[] = [];
  for (const token of text.split(/[\s,;]+/)) {
    const m = TRIGGER.exec(token.trim());
    if (!m || !/\d/.test(token)) continue;
    const sign = m[1] ? -1 : 1;
    const offset = sign * ((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 1440 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0));
    const before = 0 - offset;
    if (dueTime && (REMINDER_MINUTES as readonly number[]).includes(before)) {
      out.push({ minutes: before });
      continue;
    }
    const [h, min] = (dueTime ?? '00:00').split(':').map(Number);
    const at = h * 60 + min + offset; // minutes after the due day's midnight
    const days = Math.ceil(-at / 1440) || 0;
    if (days < 0 || days > MAX_DAYS_BEFORE) continue;
    const clock = at + days * 1440;
    out.push({ days, at: `${pad(Math.floor(clock / 60))}:${pad(clock % 60)}` });
  }
  return reminderSet(out);
}

const RRULE_KEYS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'UNTIL', 'WKST', 'COUNT', 'TT_SKIP', 'TT_WORKDAY']);

export type RepeatImport = {
  rule: string | null;
  /** TickTick's rule is one Kairos can't follow: the task comes without a repeat. */
  dropped: boolean;
  /** Kairos repeats it, but not quite as TickTick did (a count, work days): a line for the notes. */
  note?: string;
};

/**
 * A TickTick repeat ("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE", with or without "RRULE:") in Kairos's
 * stored form, anchored on the due date: weekdays, every N days/weeks/months/years, a month day,
 * the nth weekday of the month ("2nd Tue", "last Mon"), an end date. Yearly repeats keep the due
 * date's day. A count or TickTick's work-day shift keeps the repeat with a note.
 */
export function repeatOf(text: string, dueDate: string | null): RepeatImport {
  const raw = text.trim();
  if (!raw) return { rule: null, dropped: false };
  const body = /RRULE:([^\r\n]*)/i.exec(raw)?.[1] ?? (/^FREQ=/i.test(raw) ? raw.split(/\r?\n/)[0] : null);
  if (!body || !dueDate) return { rule: null, dropped: true };
  const parts = new Map<string, string>();
  for (const part of body.split(';')) {
    const [key, value] = part.split('=');
    if (key && value !== undefined) parts.set(key.trim().toUpperCase(), value.trim().toUpperCase());
  }
  if ([...parts.keys()].some((k) => !RRULE_KEYS.has(k))) return { rule: null, dropped: true };
  let freq = parts.get('FREQ') ?? '';
  let byDay = parts.get('BYDAY');
  const skip = parts.get('TT_SKIP');
  // "Every weekday" in TickTick: daily, skipping weekends.
  if (skip === 'WEEKEND' && freq === 'DAILY' && !byDay && (parts.get('INTERVAL') ?? '1') === '1') {
    freq = 'WEEKLY';
    byDay = 'MO,TU,WE,TH,FR';
  } else if (skip) return { rule: null, dropped: true };
  const segs = [`FREQ=${freq}`, `INTERVAL=${parts.get('INTERVAL') ?? '1'}`];
  if (byDay) segs.push(`BYDAY=${byDay}`);
  // Yearly on the due date's own day: Kairos keeps the anchor's month and day.
  const monthDay = parts.get('BYMONTHDAY');
  if (monthDay && freq !== 'YEARLY') segs.push(`BYMONTHDAY=${monthDay}`);
  const until = /^(\d{8})/.exec(parts.get('UNTIL') ?? '');
  if (until) segs.push(`UNTIL=${until[1]}`);
  const parsed = parseRepeat(`DTSTART:${dueDate.replace(/-/g, '')}\nRRULE:${segs.join(';')}`);
  if (!parsed) return { rule: null, dropped: true };
  const notes: string[] = [];
  const count = parts.get('COUNT');
  if (count) notes.push(`In TickTick this repeat ended after ${count} times; in Kairos it goes on until you set an end.`);
  if (parts.get('TT_WORKDAY')) notes.push('In TickTick this repeat moved to the nearest work day; Kairos keeps the day itself.');
  return { rule: formatRepeat(parsed), dropped: false, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

// --- Notes and checklists ---------------------------------------------------------------------

const CHECK_LINE = /^\s*(?:[-*+]\s*\[( |x|X)\]|([▫□☐])|([▪■☑✓✔]))\s*(.*)$/u;

/** The content split into notes text and checklist items (`- [ ]`, `- [x]`, ▫ open, ▪ done). */
export function notesAndChecklist(content: string): { notes: string; items: { text: string; done: boolean }[] } {
  const items: { text: string; done: boolean }[] = [];
  const kept: string[] = [];
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    const m = CHECK_LINE.exec(line);
    const text = m?.[4]?.trim();
    if (m && text) items.push({ text, done: (m[1] !== undefined && m[1] !== ' ') || m[3] !== undefined });
    else kept.push(line);
  }
  const notes = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { notes, items };
}

// --- The plan ---------------------------------------------------------------------------------

/** "💼WORK MEETINGS": copies of calendar meetings, which come from screenshots instead (FR-035). */
const OFF_BY_DEFAULT = /work\s*meetings?/i;

const isInbox = (name: string) => name.trim().toLowerCase() === 'inbox' || name.trim() === '';

export type BackupList = {
  name: string;
  folder: string | null;
  /** Open tasks and subtasks in it (notes and completed items not counted). */
  open: number;
  /** Already a list in Kairos (matched by name), or the Inbox. */
  inKairos: boolean;
  /** Left out unless the owner ticks it. */
  offByDefault: boolean;
};

const importable = (i: TickTickItem) => i.status === 0 && i.kind !== 'NOTE';

/** The backup's lists with their open-task counts, Inbox first, for the owner to pick from. */
export function backupLists(backup: TickTickBackup, lists: List[]): BackupList[] {
  const byName = new Map<string, BackupList>();
  for (const item of backup.items) {
    const name = isInbox(item.list) ? 'Inbox' : item.list;
    let entry = byName.get(listKey(name));
    if (!entry) {
      entry = {
        name,
        folder: item.folder || null,
        open: 0,
        inKairos: name === 'Inbox' || lists.some((l) => l.deletedAt === null && listKey(l.name) === listKey(name)),
        offByDefault: OFF_BY_DEFAULT.test(name),
      };
      byName.set(listKey(name), entry);
    }
    if (!entry.folder && item.folder) entry.folder = item.folder;
    if (importable(item)) entry.open += 1;
  }
  const sortName = (name: string) => name.replace(/^[^\p{L}\p{N}]+/u, '');
  return [...byName.values()].sort((a, b) =>
    a.name === 'Inbox' ? -1 : b.name === 'Inbox' ? 1 : sortName(a.name).localeCompare(sortName(b.name), undefined, { sensitivity: 'base' }),
  );
}

/** One edit for the sync engine to store: a new row and its fields (server field names). */
export type ImportRow = {
  entity: 'folder' | 'list' | 'tag' | 'task';
  id: string;
  fields: Record<string, unknown>;
  /** An edit to a task an earlier import added (its repeat or reminders), with what Undo puts back. */
  update?: { undo: Record<string, unknown> };
};

export type ImportPlan = {
  /** Folders, lists and tags first, then tasks, parents before their subtasks, then edits to tasks imported before. */
  rows: ImportRow[];
  counts: { folders: number; lists: number; tags: number; tasks: number; subtasks: number; repeating: number; withReminders: number; filled: number };
  skipped: { completed: number; notes: number; inSkippedLists: number; alreadyInKairos: number; repeatsDropped: number };
};

export type ImportOptions = {
  /** Backup list names (as `backupLists` gives them) to leave out. */
  skipLists: Set<string>;
  /** For times without a valid zone of their own: the owner's settings zone. */
  timeZone: string;
};

export type ExistingData = { folders: Folder[]; lists: List[]; tags: Tag[]; tasks: Task[] };

const sameTitle = (title: string) => title.trim().toLowerCase().replace(/\s+/g, ' ');

/** Everything to create for the chosen lists, matched against what Kairos already has. */
export function planImport(backup: TickTickBackup, existing: ExistingData, options: ImportOptions, newId: () => string): ImportPlan {
  const skipped = { completed: 0, notes: 0, inSkippedLists: 0, alreadyInKairos: 0, repeatsDropped: 0 };
  const counts = { folders: 0, lists: 0, tags: 0, tasks: 0, subtasks: 0, repeating: 0, withReminders: 0, filled: 0 };
  const skipKeys = new Set([...options.skipLists].map(listKey));
  const items = backup.items.filter((item) => {
    if (item.kind === 'NOTE') {
      skipped.notes += 1;
      return false;
    }
    if (item.status !== 0) {
      skipped.completed += 1;
      return false;
    }
    if (skipKeys.has(listKey(isInbox(item.list) ? 'Inbox' : item.list))) {
      skipped.inSkippedLists += 1;
      return false;
    }
    return item.title !== '' || item.content.trim() !== '';
  });

  const folderRows: ImportRow[] = [];
  const listRows: ImportRow[] = [];
  const tagRows: ImportRow[] = [];
  const folderIds = new Map<string, string>();
  for (const f of existing.folders) if (f.deletedAt === null && !folderIds.has(listKey(f.name))) folderIds.set(listKey(f.name), f.id);
  const listIds = new Map<string, string>();
  for (const l of existing.lists) if (l.deletedAt === null && !listIds.has(listKey(l.name))) listIds.set(listKey(l.name), l.id);
  const tagIds = new Map<string, string>();

  const folderId = (name: string): string => {
    const key = listKey(name);
    let id = folderIds.get(key);
    if (!id) {
      id = newId();
      folderIds.set(key, id);
      folderRows.push({ entity: 'folder', id, fields: { name } });
    }
    return id;
  };
  const listId = (name: string, folder: string): string | null => {
    if (isInbox(name)) return null;
    const key = listKey(name);
    let id = listIds.get(key);
    if (!id) {
      id = newId();
      listIds.set(key, id);
      listRows.push({ entity: 'list', id, fields: folder ? { name, folder_id: folderId(folder) } : { name } });
    }
    return id;
  };
  const tagId = (name: string): string => {
    const found = matchTag(name, existing.tags);
    if (found) return found.id;
    const key = listKey(name);
    let id = tagIds.get(key);
    if (!id) {
      id = newId();
      tagIds.set(key, id);
      tagRows.push({ entity: 'tag', id, fields: { name } });
    }
    return id;
  };

  // Tasks already in Kairos (open, or completed since), by parent, title and due date: a second
  // import finds them, and fills in a repeat or reminders an open one lacks.
  const present = new Map<string, Task>();
  for (const t of existing.tasks) {
    if (t.deletedAt) continue;
    present.set(`${t.parentId ?? ''}|${sameTitle(t.title)}|${t.dueDate ?? ''}`, t);
  }
  const updates: ImportRow[] = [];

  // Kairos has one level of subtasks: a deeper one hangs under its top-level ancestor.
  const byTickTickId = new Map(items.filter((i) => i.taskId).map((i) => [i.taskId as string, i]));
  const topOf = (item: TickTickItem): TickTickItem | null => {
    let top: TickTickItem | null = null;
    let next = item.parentId ? byTickTickId.get(item.parentId) : undefined;
    for (let depth = 0; next && next !== item && depth < 20; depth += 1) {
      top = next;
      next = next.parentId ? byTickTickId.get(next.parentId) : undefined;
    }
    return top === item ? null : top;
  };

  const kairosId = new Map<TickTickItem, string>();
  const parents: ImportRow[] = [];
  const children: ImportRow[] = [];
  const ordered = [...items].sort((a, b) => Number(topOf(a) !== null) - Number(topOf(b) !== null));
  for (const item of ordered) {
    const { notes: text, items: checks } = notesAndChecklist(item.content);
    const title = (item.title || text.split('\n')[0] || '').trim().slice(0, 500);
    const when = whenOf(item, options.timeZone);
    const top = topOf(item);
    const parentId = top ? kairosId.get(top) : undefined;
    const already = present.get(`${parentId ?? ''}|${sameTitle(title)}|${when.due_date ?? ''}`);
    if (already) {
      skipped.alreadyInKairos += 1;
      kairosId.set(item, already.id);
      if (!already.completedAt && already.dueDate) {
        const fill: Record<string, unknown> = {};
        const undo: Record<string, unknown> = {};
        const repeat = repeatOf(item.repeat, already.dueDate);
        if (repeat.rule && !already.repeatRule) {
          fill.repeat_rule = repeat.rule;
          undo.repeat_rule = null;
        }
        const reminders = remindersOf(item.reminder, already.dueTime ?? null);
        if (reminders.length > 0 && (already.reminders ?? []).length === 0) {
          fill.reminders = reminders;
          undo.reminders = [];
        }
        if (Object.keys(fill).length > 0) {
          updates.push({ entity: 'task', id: already.id, fields: fill, update: { undo } });
          counts.filled += 1;
        }
      }
      continue;
    }
    const fields: Record<string, unknown> = { title, raw_input: title, ...when };
    // Captured when it was made in TickTick (else by the backup's date), not on import day: an
    // undated task captured today is in Today and gets a start date when the day is closed (S-22).
    const captured = instantOf(item.created) ?? backup.exportedAt ?? null;
    if (captured) fields.captured_at = captured;
    let notes = item.title ? text : text.split('\n').slice(1).join('\n').trim();
    const repeat = repeatOf(item.repeat, when.due_date ?? null);
    if (repeat.rule) {
      fields.repeat_rule = repeat.rule;
      counts.repeating += 1;
      if (repeat.note) notes = `${notes ? `${notes}\n\n` : ''}${repeat.note}`;
    } else if (repeat.dropped) {
      skipped.repeatsDropped += 1;
      notes = `${notes ? `${notes}\n\n` : ''}Repeated in TickTick as "${item.repeat.trim()}" — Kairos can't repeat it that way; set the repeat again.`;
    }
    if (notes) fields.notes = notes.slice(0, NOTES_MAX);
    if (checks.length > 0) fields.checklist = checks.map((c) => ({ id: newId(), text: c.text.slice(0, 500), done: c.done }));
    if (when.due_date) {
      const reminders = remindersOf(item.reminder, when.due_time ?? null);
      if (reminders.length > 0) {
        fields.reminders = reminders;
        counts.withReminders += 1;
      }
    }
    const priority = item.priority >= 5 ? 3 : item.priority >= 3 ? 2 : item.priority >= 1 ? 1 : 0;
    // Like a typed `!` mark: only what TickTick says is sent, so the AI may still judge urgency.
    for (const [field, value] of Object.entries(marksFromPriority(priority, true))) if (value !== null) fields[field] = value;
    const list = listId(item.list, item.folder);
    if (list !== null) fields.list_id = list;
    if (item.tags.length > 0) fields.tag_ids = item.tags.map(tagId);
    const id = newId();
    kairosId.set(item, id);
    if (parentId) {
      fields.parent_id = parentId;
      children.push({ entity: 'task', id, fields });
      counts.subtasks += 1;
    } else {
      parents.push({ entity: 'task', id, fields });
      counts.tasks += 1;
    }
  }
  counts.folders = folderRows.length;
  counts.lists = listRows.length;
  counts.tags = tagRows.length;
  return { rows: [...folderRows, ...listRows, ...tagRows, ...parents, ...children, ...updates], counts, skipped };
}

/** "the 2 lists, 10 tags and 135 tasks" — what an import will add, for the confirm button. */
export function planSummary(plan: ImportPlan): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => {
    if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(plan.counts.folders, 'folder', 'folders');
  add(plan.counts.lists, 'list', 'lists');
  add(plan.counts.tags, 'tag', 'tags');
  add(plan.counts.tasks, 'task', 'tasks');
  add(plan.counts.subtasks, 'subtask', 'subtasks');
  const filled = plan.counts.filled;
  if (filled > 0) parts.push(`repeats and reminders for ${filled} ${filled === 1 ? 'task' : 'tasks'} imported before`);
  if (parts.length === 0) return 'nothing new';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
