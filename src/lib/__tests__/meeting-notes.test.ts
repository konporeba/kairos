import { type AiChange, canUndo, meetingSuggestionLabel, pendingSuggestions, suggestionFresh } from '@/lib/ai-changes';
import { firstKeptNoteDay, meetingNoteEntity, noteLabel, safeLink, tasksFromNote } from '@/lib/meeting-notes';
import { type Change, overlay } from '@/lib/sync-model';
import { type Task, taskEntity } from '@/lib/tasks';

const NOTE = '2c000000-0000-4000-8000-000000000001';

const serverNote = {
  id: NOTE,
  origin: 'wispr',
  title: 'Weekly sync',
  started_at: '2026-12-20T09:00:00Z',
  attendees: [{ name: 'Anna Kowalska', relationship: 'colleague' }, { name: '' }, 'junk'],
  summary: '### Next Steps\n- Tom will check pricing',
  notes: '',
  share_link: 'https://app.wisprflow.ai/m/abc',
  status: 'done',
  processed_at: '2026-12-20T09:30:00Z',
  field_edited_at: null,
  field_source: null,
  updated_at: '2026-12-20T09:30:00Z',
};

const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', title: 'Send the agenda', rawInput: 'send the agenda', dueDate: null, dueTime: null, important: null, urgent: null,
  startDate: null, startTime: null, durationMinutes: null, listId: null, tagIds: [], parentId: null, checklist: [], keywords: [],
  completedAt: null, deletedAt: null, boardStatus: 'todo', reminders: [], repeatRule: null, repeatFrom: 'due', repeatOf: null,
  waitingFor: null, followUpOn: null, followUpCount: 0, followedUpOn: null, meetingNoteId: NOTE, sourceQuote: "I'll send the agenda", captureKind: null, projectId: null, completedEstimateMinutes: null, completedEstimateSource: null, stuckDecidedAt: null, researchHint: null, researchDismissedAt: null, notes: '',
  capturedAt: '2026-12-20T09:30:00.000Z', fieldEditedAt: {}, fieldSource: {}, ...over,
});

const log = (over: Partial<AiChange>): AiChange => ({
  id: 'a1', rowId: 't1', field: 'created', before: null, after: { title: 'Send the agenda' }, confidence: 0.9,
  model: 'claude-haiku-5-5', kind: 'applied', status: 'active', batchId: NOTE, createdAt: '2026-12-20T09:30:00.000Z',
  fieldEditedAt: {}, fieldSource: {}, ...over,
});

describe('meeting note entity (S-12)', () => {
  it('keeps the last 90 days, and any note not read yet (review F7)', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    expect(firstKeptNoteDay(now)).toBe('2026-09-21');
    expect(meetingNoteEntity.fullFetchFilters(now)).toEqual(['started_at.gte.2026-09-21,status.neq.done']);
    const note = meetingNoteEntity.fromRow(serverNote);
    expect(meetingNoteEntity.keep({ ...note, startedAt: '2026-09-21T08:00:00Z' }, now)).toBe(true);
    expect(meetingNoteEntity.keep({ ...note, startedAt: '2026-09-20T23:00:00Z' }, now)).toBe(false);
    expect(meetingNoteEntity.keep({ ...note, startedAt: '2026-01-05T08:00:00Z', status: 'failed' }, now)).toBe(true);
  });

  it('reads a server row leniently: names only, a safe link', () => {
    expect(meetingNoteEntity.fromRow(serverNote)).toEqual({
      id: NOTE,
      origin: 'wispr',
      title: 'Weekly sync',
      startedAt: '2026-12-20T09:00:00Z',
      attendees: [{ name: 'Anna Kowalska', relationship: 'colleague' }],
      summary: '### Next Steps\n- Tom will check pricing',
      notes: '',
      shareLink: 'https://app.wisprflow.ai/m/abc',
      status: 'done',
      processedAt: '2026-12-20T09:30:00Z',
      fieldEditedAt: {},
      fieldSource: {},
    });
    expect(meetingNoteEntity.fromRow({ ...serverNote, share_link: 'javascript:alert(1)' }).shareLink).toBeNull();
    expect(safeLink('not a url')).toBeNull();
  });

  it('creates only a paste with a start and text, titled "Meeting notes" when blank', () => {
    expect(meetingNoteEntity.create('p1', { origin: 'paste', title: ' ', started_at: '2026-12-20T08:00:00Z', summary: 'notes' })).toMatchObject({
      origin: 'paste',
      title: 'Meeting notes',
      status: 'pending',
    });
    expect(meetingNoteEntity.create('p1', { origin: 'wispr', started_at: '2026-12-20T08:00:00Z', summary: 'x' })).toBeNull();
    expect(meetingNoteEntity.create('p1', { started_at: '2026-12-20T08:00:00Z', summary: '  ' })).toBeNull();
    expect(meetingNoteEntity.create('p1', { summary: 'x' })).toBeNull();
  });

  it('shows a pending paste on the device, and only the owner edits pastes', () => {
    const wispr = meetingNoteEntity.fromRow(serverNote);
    const outbox: Change[] = [
      { id: 'c1', entity: 'meeting_note', row_id: 'p1', edited_at: '2026-12-20T10:00:00Z', source: 'owner',
        fields: { origin: 'paste', title: 'Supplier call', started_at: '2026-12-20T08:00:00Z', summary: 'Tom will check pricing' } },
      { id: 'c2', entity: 'meeting_note', row_id: 'p1', edited_at: '2026-12-20T10:01:00Z', source: 'owner', fields: { summary: '' } },
      { id: 'c3', entity: 'meeting_note', row_id: NOTE, edited_at: '2026-12-20T10:01:00Z', source: 'owner', fields: { title: 'Renamed' } },
    ];
    const rows = overlay(meetingNoteEntity, [wispr], outbox);
    expect(rows.find((r) => r.id === 'p1')).toMatchObject({ pending: true, title: 'Supplier call', summary: 'Tom will check pricing', status: 'pending' });
    expect(rows.find((r) => r.id === NOTE)).toMatchObject({ title: 'Weekly sync' });
  });

  it('labels a note and lists the live tasks made from it', () => {
    const now = new Date(2026, 11, 21);
    expect(noteLabel({ title: 'Weekly sync', startedAt: '2026-12-20T09:00:00Z' }, now)).toBe('Weekly sync · 20 Dec');
    expect(noteLabel({ title: 'Old', startedAt: '2025-03-04T09:00:00Z' }, now)).toBe('Old · 4 Mar 2025');
    const tasks = [task(), task({ id: 't2', deletedAt: '2026-12-20T10:00:00Z' }), task({ id: 't3', meetingNoteId: null })];
    expect(tasksFromNote(NOTE, tasks).map((t) => t.id)).toEqual(['t1']);
  });

  it('carries the meeting and quote on tasks, and rows stored before S-12 have none', () => {
    expect(taskEntity.fromRow({ id: 't1', title: 'x', raw_input: 'x', due_date: null, due_time: null, completed_at: null, deleted_at: null,
      captured_at: '2026-12-20T09:00:00Z', field_edited_at: null, meeting_note_id: NOTE, source_quote: '  send it  ' })).toMatchObject({
      meetingNoteId: NOTE,
      sourceQuote: 'send it', captureKind: null,
    });
    const old = { ...task() } as Partial<Task>;
    delete old.meetingNoteId;
    delete old.sourceQuote;
    expect(taskEntity.normalise(old as Task)).toMatchObject({ meetingNoteId: null, sourceQuote: null });
  });
});

describe('meeting rows in the AI log (S-12)', () => {
  it('a created task can be undone while it is live', () => {
    expect(canUndo(log({}), task())).toBe(true);
    expect(canUndo(log({}), task({ deletedAt: '2026-12-20T10:00:00Z' }))).toBe(false);
    expect(canUndo(log({ status: 'undone' }), task())).toBe(false);
    expect(canUndo(log({}), undefined)).toBe(false);
  });

  it('"keep?" stays open while the task is live; "waiting for?" until it waits on someone', () => {
    const keep = log({ id: 's1', field: 'keep', kind: 'suggested', after: true });
    const waiting = log({ id: 's2', field: 'waiting_for', kind: 'suggested', before: null, after: 'Anna' });
    expect(suggestionFresh(keep, task({ title: 'Edited' }))).toBe(true);
    expect(suggestionFresh(keep, task({ deletedAt: '2026-12-20T10:00:00Z' }))).toBe(false);
    expect(suggestionFresh(waiting, task())).toBe(true);
    expect(suggestionFresh(waiting, task({ waitingFor: 'Tom' }))).toBe(false);
    expect(pendingSuggestions([keep, waiting], [task()]).map((c) => c.id).sort()).toEqual(['s1', 's2']);
  });

  it('labels the chips', () => {
    expect(meetingSuggestionLabel({ field: 'keep', after: true })).toBe('From meeting · keep?');
    expect(meetingSuggestionLabel({ field: 'waiting_for', after: 'Anna' })).toBe('Waiting for Anna?');
    expect(meetingSuggestionLabel({ field: 'waiting_for', after: null })).toBe("Someone else's?");
  });
});
