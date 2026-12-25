import type { Folder, List } from '@/lib/lists';
import { parseRepeat } from '@/lib/recurrence';
import type { Tag } from '@/lib/tags';
import type { Task } from '@/lib/tasks';
import {
  backupLists,
  instantOf,
  notesAndChecklist,
  parseCsv,
  planImport,
  planSummary,
  readTickTickBackup,
  remindersOf,
  repeatOf,
  type TickTickBackup,
  type TickTickItem,
  whenOf,
} from '@/lib/ticktick-import';

const HEADER =
  '"Folder Name","List Name","Title","Kind","Tags","Content","Is Check list","Start Date","Due Date","Reminder","Repeat","Priority","Status","Created Time","Completed Time","Order","Timezone","Is All Day","Is Floating","Column Name","Column Order","View Mode","taskId","parentId"';

const csvRow = (cells: string[]) => cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(',');

const BACKUP = [
  '"Date: 2026-12-24+0000"',
  '"Version: 7.1"',
  '"Status: \n0 Normal\n1 Completed\n2 Archived"',
  HEADER,
  csvRow(['Work', 'Clients', 'Send offer to Anna', 'TEXT', 'client, urgent', 'Price list attached\n- [ ] check VAT\n- [x] draft', 'N', '2026-12-28T09:00:00+0000', '2026-12-28T09:00:00+0000', 'TRIGGER:-PT15M', '', '5', '0', '2026-12-20T10:00:00+0000', '', '1', 'Europe/Warsaw', 'false', 'false', '', '', 'list', 't1', '']),
  csvRow(['', 'Inbox', 'Buy filters', 'TEXT', '', '', 'N', '', '', '', '', '0', '0', '', '', '2', 'Europe/Warsaw', '', 'false', '', '', 'list', 't2', '']),
  csvRow(['', 'Inbox', 'Old done thing', 'TEXT', '', '', 'N', '', '', '', '', '0', '2', '', '', '3', 'Europe/Warsaw', '', 'false', '', '', 'list', 't3', '']),
  csvRow(['', 'Home', 'Wi-Fi password', 'NOTE', '', 'secret', 'N', '', '', '', '', '0', '0', '', '', '4', 'Europe/Warsaw', '', 'false', '', '', 'list', 't4', '']),
  csvRow(['', '💼WORK MEETINGS', 'Weekly sync', 'TEXT', '', '', 'N', '2026-12-29T08:00:00+0000', '2026-12-29T09:00:00+0000', '', '', '0', '0', '', '', '5', 'Europe/Warsaw', 'false', 'false', '', '', 'list', 't5', '']),
  csvRow(['', 'Home', 'Water plants', 'TEXT', 'home', '', 'N', '2026-12-26T23:00:00+0000', '2026-12-26T23:00:00+0000', 'TRIGGER:P0DT9H0M0S', 'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=SU', '3', '0', '', '', '6', 'Europe/Warsaw', 'true', 'false', '', '', 'list', 't6', '']),
  csvRow(['Work', 'Clients', 'Ask Anna for the PO', 'TEXT', '', '', 'N', '', '', '', '', '0', '0', '', '', '7', 'Europe/Warsaw', '', 'false', '', '', 'list', 't7', 't1']),
  csvRow(['Work', 'Clients', 'Find the PO number', 'TEXT', '', '', 'N', '', '', '', '', '0', '0', '', '', '8', 'Europe/Warsaw', '', 'false', '', '', 'list', 't8', 't7']),
].join('\n');

const list = (id: string, name: string): List => ({ id, name, folderId: null, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {} });
const tag = (id: string, name: string): Tag => ({ id, name, colour: null, deletedAt: null, fieldEditedAt: {}, fieldSource: {} }) as Tag;
const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, title: id, dueDate: null, parentId: null, completedAt: null, deletedAt: null, ...over }) as Task;

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

function read(text = BACKUP): TickTickBackup {
  const backup = readTickTickBackup(text);
  if ('error' in backup) throw new Error(backup.error);
  return backup;
}

const item = (over: Partial<TickTickItem>): TickTickItem => ({
  taskId: null, parentId: null, folder: '', list: 'Inbox', title: 't', kind: 'TEXT', tags: [], content: '', startDate: '', dueDate: '',
  allDay: null, timeZone: 'Europe/Warsaw', reminder: '', repeat: '', priority: 0, status: 0, created: '', ...over,
});

describe('parseCsv', () => {
  it('reads quoted commas, quotes and line breaks', () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\r\nx,,y')).toEqual([
      ['a', 'b, c', 'say "hi"', 'two\nlines'],
      ['x', '', 'y'],
    ]);
  });

  it('skips a byte-order mark', () => {
    expect(parseCsv('\ufeff"a",b')).toEqual([['a', 'b']]);
  });
});

describe('readTickTickBackup', () => {
  it('finds the table under the export notes', () => {
    const backup = read();
    expect(backup.items).toHaveLength(8);
    expect(backup.items[0]).toMatchObject({ folder: 'Work', list: 'Clients', title: 'Send offer to Anna', tags: ['client', 'urgent'], priority: 5, status: 0, allDay: false, taskId: 't1', created: '2026-12-20T10:00:00+0000' });
    expect(backup.exportedAt).toBe('2026-12-24T00:00:00.000Z');
    expect(backup.items[6]).toMatchObject({ parentId: 't1' });
    expect(backup.items[7]).toMatchObject({ parentId: 't7' });
  });

  it('refuses a file without the TickTick columns', () => {
    expect(readTickTickBackup('name,email\nAnna,a@x')).toEqual({ error: expect.stringContaining('TickTick backup') });
  });
});

describe('whenOf', () => {
  it('reads a timed task in its own zone', () => {
    expect(whenOf(item({ startDate: '2026-12-28T09:00:00+0000', dueDate: '2026-12-28T09:00:00+0000', allDay: false }), 'UTC')).toEqual({
      due_date: '2026-12-28',
      due_time: '10:00',
    });
  });

  it('reads an all-day task stored as local midnight', () => {
    expect(whenOf(item({ startDate: '2026-12-26T23:00:00+0000', dueDate: '2026-12-26T23:00:00+0000', allDay: true }), 'UTC')).toEqual({ due_date: '2026-12-27' });
  });

  it('turns a timed range in one day into a time and a duration', () => {
    expect(whenOf(item({ startDate: '2026-12-29T08:00:00+0000', dueDate: '2026-12-29T09:30:00+0000', allDay: false }), 'UTC')).toEqual({
      due_date: '2026-12-29',
      due_time: '09:00',
      duration_minutes: 90,
    });
  });

  it('turns a range over days into a start and a due date (all-day ends exclusive)', () => {
    expect(whenOf(item({ startDate: '2026-12-27T23:00:00+0000', dueDate: '2026-12-30T23:00:00+0000', allDay: true }), 'UTC')).toEqual({
      start_date: '2026-12-28',
      due_date: '2026-12-30',
    });
  });

  it('has no dates without any, and falls back to the given zone', () => {
    expect(whenOf(item({}), 'UTC')).toEqual({});
    expect(whenOf(item({ dueDate: '2026-12-28T09:00:00+0000', allDay: false, timeZone: 'Not/AZone' }), 'UTC')).toEqual({ due_date: '2026-12-28', due_time: '09:00' });
  });
});

describe('remindersOf', () => {
  it('keeps standard offsets before a due time', () => {
    expect(remindersOf('TRIGGER:PT0S,TRIGGER:-PT15M,TRIGGER:-P1D', '15:00')).toEqual([{ minutes: 0 }, { minutes: 15 }, { minutes: 1440 }]);
  });

  it('turns other offsets into a clock time', () => {
    expect(remindersOf('TRIGGER:-PT2H', '15:00')).toEqual([{ days: 0, at: '13:00' }]);
  });

  it('reads all-day reminders as a day and a time', () => {
    expect(remindersOf('TRIGGER:P0DT9H0M0S', null)).toEqual([{ days: 0, at: '09:00' }]);
    // 15 hours before the due day's midnight: the day before at 09:00.
    expect(remindersOf('TRIGGER:-P0DT15H0M0S', null)).toEqual([{ days: 1, at: '09:00' }]);
    expect(remindersOf('TRIGGER:-P1DT15H0M0S', null)).toEqual([{ days: 2, at: '09:00' }]);
  });

  it('reads reminders written as bare durations, one per line', () => {
    expect(remindersOf('-PT5M', '10:00')).toEqual([{ minutes: 5 }]);
    expect(remindersOf('PT0S', '10:00')).toEqual([{ minutes: 0 }]);
    expect(remindersOf('-PT5M\n-PT30M', '10:00')).toEqual([{ minutes: 5 }, { minutes: 30 }]);
    expect(remindersOf('-P0DT15H0M0S\n-P1DT15H0M0S', null)).toEqual([{ days: 1, at: '09:00' }, { days: 2, at: '09:00' }]);
    expect(remindersOf('soon', '10:00')).toEqual([]);
  });

  it('drops reminders too early or after the due moment', () => {
    expect(remindersOf('TRIGGER:-P10D', '15:00')).toEqual([]);
    expect(remindersOf('TRIGGER:P1DT9H0M0S', null)).toEqual([]);
  });
});

describe('repeatOf', () => {
  it('keeps the rules Kairos can repeat, anchored on the due date', () => {
    const { rule, dropped } = repeatOf('RRULE:FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=MO,WE', '2026-12-28');
    expect(dropped).toBe(false);
    expect(parseRepeat(rule)).toEqual({ start: '2026-12-28', freq: 'weekly', interval: 2, byDay: [1, 3] });
  });

  it('reads TickTick "every weekday" (daily, skipping weekends)', () => {
    expect(parseRepeat(repeatOf('RRULE:FREQ=DAILY;INTERVAL=1;TT_SKIP=WEEKEND', '2026-12-28').rule)).toMatchObject({ freq: 'weekly', byDay: [1, 2, 3, 4, 5] });
  });

  it('reads rules written without "RRULE:", as TickTick backups do', () => {
    expect(parseRepeat(repeatOf('FREQ=DAILY', '2026-12-28').rule)).toEqual({ start: '2026-12-28', freq: 'daily', interval: 1 });
    expect(parseRepeat(repeatOf('FREQ=WEEKLY;WKST=MO;INTERVAL=2;BYDAY=TH', '2026-12-31').rule)).toMatchObject({ freq: 'weekly', interval: 2, byDay: [4] });
    expect(parseRepeat(repeatOf('FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO,TU,TH,FR', '2026-12-28').rule)).toMatchObject({ byDay: [1, 2, 3, 4, 5] });
    expect(parseRepeat(repeatOf('FREQ=MONTHLY;BYMONTHDAY=11', '2027-01-11').rule)).toMatchObject({ freq: 'monthly', byMonthDay: 11 });
  });

  it('keeps yearly repeats on the due date and monthly ones on the nth weekday', () => {
    expect(parseRepeat(repeatOf('FREQ=YEARLY;INTERVAL=1;BYMONTH=8;BYMONTHDAY=21', '2027-08-21').rule)).toEqual({ start: '2027-08-21', freq: 'yearly', interval: 1 });
    expect(parseRepeat(repeatOf('FREQ=MONTHLY;INTERVAL=1;BYDAY=2WE', '2027-01-13').rule)).toMatchObject({ freq: 'monthly', byNth: { n: 2, day: 3 } });
    expect(parseRepeat(repeatOf('FREQ=MONTHLY;INTERVAL=6;BYDAY=3TU', '2027-01-19').rule)).toMatchObject({ interval: 6, byNth: { n: 3, day: 2 } });
  });

  it('keeps a counted or work-day repeat, with a note', () => {
    const counted = repeatOf('FREQ=MONTHLY;COUNT=23;BYDAY=-1MO', '2026-12-28');
    expect(parseRepeat(counted.rule)).toMatchObject({ byNth: { n: -1, day: 1 } });
    expect(counted.note).toContain('ended after 23 times');
    expect(repeatOf('FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1;TT_WORKDAY=1', '2027-01-01').note).toContain('work day');
  });

  it('drops rules outside Kairos repeats', () => {
    expect(repeatOf('RRULE:FREQ=MONTHLY;BYDAY=2TU,4TU', '2026-12-28')).toEqual({ rule: null, dropped: true });
    expect(repeatOf('FREQ=HOURLY', '2026-12-28')).toEqual({ rule: null, dropped: true });
    expect(repeatOf('FREQ=DAILY', null)).toEqual({ rule: null, dropped: true });
    expect(repeatOf('', '2026-12-28')).toEqual({ rule: null, dropped: false });
  });
});

describe('notesAndChecklist', () => {
  it('moves checklist lines out of the notes', () => {
    expect(notesAndChecklist('Intro\n- [ ] one\n- [x] two\n▫three\n▪four\n\n\n\nEnd')).toEqual({
      notes: 'Intro\n\nEnd',
      items: [
        { text: 'one', done: false },
        { text: 'two', done: true },
        { text: 'three', done: false },
        { text: 'four', done: true },
      ],
    });
  });
});

describe('backupLists', () => {
  it('lists Inbox first, counts open items and turns WORK MEETINGS off', () => {
    expect(backupLists(read(), [list('l1', 'home')])).toEqual([
      { name: 'Inbox', folder: null, open: 1, inKairos: true, offByDefault: false },
      { name: 'Clients', folder: 'Work', open: 3, inKairos: false, offByDefault: false },
      { name: 'Home', folder: null, open: 1, inKairos: true, offByDefault: false },
      { name: '💼WORK MEETINGS', folder: null, open: 1, inKairos: false, offByDefault: true },
    ]);
  });
});

describe('planImport', () => {
  const existing = { folders: [] as Folder[], lists: [list('l-home', 'Home')], tags: [tag('g-home', 'Home')], tasks: [] as Task[] };

  it('plans folders, lists, tags and active tasks, parents first', () => {
    const plan = planImport(read(), existing, { skipLists: new Set(['💼WORK MEETINGS']), timeZone: 'Europe/Warsaw' }, ids());
    expect(plan.counts).toEqual({ folders: 1, lists: 1, tags: 2, tasks: 3, subtasks: 2, repeating: 1, withReminders: 2, filled: 0 });
    expect(plan.skipped).toEqual({ completed: 1, notes: 1, inSkippedLists: 1, alreadyInKairos: 0, repeatsDropped: 0 });
    expect(plan.rows.map((r) => r.entity)).toEqual(['folder', 'list', 'tag', 'tag', 'task', 'task', 'task', 'task', 'task']);

    const [folderRow, listRow] = plan.rows;
    expect(listRow.fields).toEqual({ name: 'Clients', folder_id: folderRow.id });
    const offer = plan.rows.find((r) => r.fields.title === 'Send offer to Anna');
    expect(offer?.fields).toMatchObject({
      due_date: '2026-12-28',
      due_time: '10:00',
      important: true,
      urgent: true,
      list_id: listRow.id,
      notes: 'Price list attached',
      reminders: [{ minutes: 15 }],
      checklist: [expect.objectContaining({ text: 'check VAT', done: false }), expect.objectContaining({ text: 'draft', done: true })],
      // Captured when it was made in TickTick, so the import does not fill Today.
      captured_at: '2026-12-20T10:00:00.000Z',
    });
    const plants = plan.rows.find((r) => r.fields.title === 'Water plants');
    expect(plants?.fields).toMatchObject({ due_date: '2026-12-27', list_id: 'l-home', tag_ids: ['g-home'], important: true, reminders: [{ days: 0, at: '09:00' }] });
    expect(plants?.fields.urgent).toBeUndefined();
    const inbox = plan.rows.find((r) => r.fields.title === 'Buy filters');
    // No "Created Time": captured by the backup's date.
    expect(inbox?.fields).toEqual({ title: 'Buy filters', raw_input: 'Buy filters', captured_at: '2026-12-24T00:00:00.000Z' });
    // A sub-subtask hangs under the top-level task (one level in Kairos).
    const subs = plan.rows.filter((r) => r.fields.parent_id !== undefined);
    expect(subs.map((r) => [r.fields.title, r.fields.parent_id])).toEqual([
      ['Ask Anna for the PO', offer?.id],
      ['Find the PO number', offer?.id],
    ]);
    expect(planSummary(plan)).toBe('1 folder, 1 list, 2 tags, 3 tasks and 2 subtasks');
  });

  it('skips what an earlier import already added', () => {
    const tasks = [task('k1', { title: 'send offer to anna', dueDate: '2026-12-28' }), task('k2', { title: 'Ask Anna for the PO', parentId: 'k1' })];
    const plan = planImport(read(), { ...existing, tasks }, { skipLists: new Set(['💼WORK MEETINGS']), timeZone: 'Europe/Warsaw' }, ids());
    expect(plan.skipped.alreadyInKairos).toBe(2);
    // The remaining sub-subtask joins the task already in Kairos.
    expect(plan.rows.find((r) => r.fields.title === 'Find the PO number')?.fields.parent_id).toBe('k1');
  });

  it('reads TickTick instants, and leaves capture time to the import without any', () => {
    expect(instantOf('2026-12-20T10:00:00+0000')).toBe('2026-12-20T10:00:00.000Z');
    expect(instantOf('2026-12-20T10:00:00+0130')).toBe('2026-12-20T08:30:00.000Z');
    expect(instantOf('2026-12-24+0000')).toBe('2026-12-24T00:00:00.000Z');
    expect(instantOf('')).toBeNull();
    expect(instantOf('soon')).toBeNull();
    const plan = planImport({ items: [item({ title: 'Undated' })] }, existing, { skipLists: new Set(), timeZone: 'UTC' }, ids());
    expect(plan.rows[0].fields.captured_at).toBeUndefined();
  });

  it('fills a repeat and reminders into a task an earlier import brought without them', () => {
    const earlier = task('k6', { title: 'Water plants', dueDate: '2026-12-27', repeatRule: null, reminders: [] } as Partial<Task>);
    const plan = planImport(read(), { ...existing, tasks: [earlier] }, { skipLists: new Set(['💼WORK MEETINGS']), timeZone: 'Europe/Warsaw' }, ids());
    const fill = plan.rows.find((r) => r.id === 'k6');
    expect(fill).toEqual({
      entity: 'task',
      id: 'k6',
      fields: { repeat_rule: 'DTSTART:20261227\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=SU', reminders: [{ days: 0, at: '09:00' }] },
      update: { undo: { repeat_rule: null, reminders: [] } },
    });
    expect(plan.counts.filled).toBe(1);
    expect(planSummary(plan)).toContain('repeats and reminders for 1 task imported before');
    // What the owner set in Kairos stays.
    const kept = task('k6', { title: 'Water plants', dueDate: '2026-12-27', repeatRule: 'DTSTART:20261227\nRRULE:FREQ=DAILY;INTERVAL=1', reminders: [{ minutes: 0 }] } as Partial<Task>);
    const again = planImport(read(), { ...existing, tasks: [kept] }, { skipLists: new Set(['💼WORK MEETINGS']), timeZone: 'Europe/Warsaw' }, ids());
    expect(again.rows.find((r) => r.id === 'k6')).toBeUndefined();
  });

  it('notes a repeat Kairos cannot keep', () => {
    const backup = { items: [item({ title: 'Pay rent', dueDate: '2026-12-28T09:00:00+0000', allDay: false, repeat: 'RRULE:FREQ=MONTHLY;BYDAY=-1FR,-1MO' })] };
    const plan = planImport(backup, existing, { skipLists: new Set(), timeZone: 'UTC' }, ids());
    expect(plan.skipped.repeatsDropped).toBe(1);
    expect(plan.rows[0].fields.repeat_rule).toBeUndefined();
    expect(plan.rows[0].fields.notes).toContain('Repeated in TickTick');
  });
});
