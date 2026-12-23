import { type AiChange, isMeetingSuggestion, mergeTarget, pendingSuggestions, suggestionFresh } from '@/lib/ai-changes';
import { mergedSources } from '@/lib/merged-sources';
import { mergeRecordOf, mergeResultOf, mergeTasks, OFFLINE_MESSAGE, refusalText, undoMerge } from '@/lib/merge-api';
import { type Task, taskEntity } from '@/lib/tasks';

const mockCalls: { fn: string; args: unknown }[] = [];
const mockReplies: ({ data: unknown; error: unknown } | Error)[] = [];

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args: unknown) => {
      mockCalls.push({ fn, args });
      return {
        abortSignal: () => {
          const reply = mockReplies.shift() ?? { data: null, error: null };
          return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
        },
      };
    },
  },
}));

const change = (over: Partial<AiChange> = {}): AiChange => ({
  id: 'm1',
  rowId: 'new',
  field: 'merge',
  before: null,
  after: { into: 'old', title: 'Call Anna re the offer' },
  confidence: 0.92,
  model: 'claude-haiku-5-5',
  kind: 'suggested',
  status: 'active',
  batchId: 'b1',
  createdAt: '2027-01-05T09:00:00Z',
  fieldEditedAt: {},
  fieldSource: {},
  ...over,
});

const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, title: id, deletedAt: null, completedAt: null, capturedAt: '2027-01-05T08:00:00Z', meetingNoteId: null, captureKind: null, ...over }) as Task;

describe('merge suggestions on the device (S-16)', () => {
  it('reads the task it points at leniently', () => {
    expect(mergeTarget(change())).toEqual({ into: 'old', title: 'Call Anna re the offer' });
    expect(mergeTarget(change({ after: { into: 'old' } }))).toEqual({ into: 'old', title: 'another task' });
    expect(mergeTarget(change({ after: { title: 'x' } }))).toBeNull();
    expect(mergeTarget(change({ after: 'old' }))).toBeNull();
    expect(mergeTarget(change({ field: 'keep' }))).toBeNull();
  });

  it('gets its own chip', () => {
    expect(isMeetingSuggestion(change())).toBe(true);
    expect(isMeetingSuggestion(change({ kind: 'applied' }))).toBe(false);
  });

  it('is open while both tasks are live and open', () => {
    const tasks = [task('new'), task('old')];
    expect(pendingSuggestions([change()], tasks).map((c) => c.id)).toEqual(['m1']);
    expect(pendingSuggestions([change()], [task('new'), task('old', { completedAt: '2027-01-05T10:00:00Z' })])).toEqual([]);
    expect(pendingSuggestions([change()], [task('new'), task('old', { deletedAt: '2027-01-05T10:00:00Z' })])).toEqual([]);
    expect(pendingSuggestions([change()], [task('new', { completedAt: '2027-01-05T10:00:00Z' }), task('old')])).toEqual([]);
    // The other task is not on the device: open tasks always are, so it is closed or gone.
    expect(pendingSuggestions([change()], [task('new')])).toEqual([]);
    // Without the task list (a single-task check), only the task itself is checked.
    expect(suggestionFresh(change(), task('new'))).toBe(true);
  });
});

describe('"Also from" on a kept task', () => {
  it('names each merged task by where it came from, oldest first', () => {
    const now = new Date('2027-01-06T12:00:00Z');
    const notes = [{ id: 'n1', title: 'Weekly sync', startedAt: '2027-01-05T09:00:00Z' }];
    const tasks = [
      task('kept'),
      task('a', { mergedInto: 'kept', deletedAt: '2027-01-06T10:00:00Z', meetingNoteId: 'n1', capturedAt: '2027-01-05T10:00:00Z' }),
      task('b', { mergedInto: 'kept', deletedAt: '2027-01-06T10:00:00Z', captureKind: 'photo', capturedAt: '2027-01-05T11:00:00Z' }),
      task('c', { title: 'Ring Anna', mergedInto: 'kept', deletedAt: '2027-01-06T10:00:00Z', capturedAt: '2027-01-05T12:00:00Z' }),
      task('d', { mergedInto: 'kept', deletedAt: '2027-01-06T10:00:00Z', meetingNoteId: 'gone', capturedAt: '2027-01-05T13:00:00Z' }),
      // Undone merges are back and no longer point here.
      task('e', { mergedInto: undefined }),
    ];
    const labels = mergedSources({ id: 'kept' }, tasks, notes, now);
    expect(labels).toHaveLength(4);
    expect(labels[0]).toMatch(/^Weekly sync · /);
    expect(labels.slice(1)).toEqual(['a photo', '“Ring Anna”', 'a meeting']);
  });
});

describe('the merged-into link', () => {
  it('comes from the server and keeps a merged task on the device', () => {
    const row = { id: 't', title: 't', raw_input: 't', captured_at: '2026-01-01T00:00:00Z', deleted_at: '2026-01-02T00:00:00Z', merged_into: 'kept' };
    const merged = taskEntity.fromRow(row as never);
    expect(merged.mergedInto).toBe('kept');
    expect(taskEntity.keep(merged, new Date('2027-01-01T00:00:00Z'))).toBe(true);
    expect(taskEntity.keep({ ...merged, mergedInto: undefined }, new Date('2027-01-01T00:00:00Z'))).toBe(false);
    expect(taskEntity.columns).toContain('merged_into');
    expect(taskEntity.fullFetchFilters(new Date('2027-01-01T00:00:00Z'))[0]).toContain('merged_into.not.is.null');
  });

  it('is never written from the device', () => {
    expect(Object.keys(taskEntity.fieldToKey)).not.toContain('merged_into');
  });
});

describe('merge and undo calls', () => {
  beforeEach(() => {
    mockCalls.length = 0;
    mockReplies.length = 0;
  });

  it('merges, reading the ids back', async () => {
    mockReplies.push({ data: { merge_id: 'g', kept_id: 'old', merged_id: 'new' }, error: null });
    expect(await mergeTasks('m1')).toEqual({ mergeId: 'g', keptId: 'old', mergedId: 'new' });
    expect(mockCalls).toEqual([{ fn: 'merge_tasks', args: { p_change: 'm1' } }]);
  });

  it('passes on the server\'s reason when a merge or undo is refused', async () => {
    mockReplies.push({ data: null, error: { code: '55000', message: 'Both tasks must still be open' } });
    expect(await mergeTasks('m1')).toBe('Both tasks must still be open');
    mockReplies.push({ data: null, error: { code: '55000', message: 'Changed since the merge' } });
    expect(await undoMerge('g')).toBe('Changed since the merge');
    mockReplies.push({ data: { merge_id: 'g' }, error: null });
    expect(await undoMerge('g')).toBeNull();
  });

  it('says a connection is needed when the call cannot be made', async () => {
    mockReplies.push(new Error('Failed to fetch'));
    expect(await mergeTasks('m1')).toBe(OFFLINE_MESSAGE);
    expect(refusalText({ message: 'TypeError: Failed to fetch' }, 'x')).toBe(OFFLINE_MESSAGE);
    expect(refusalText({ code: 'P0002', message: 'no such merge' }, 'x')).toBe('This is no longer open');
    expect(refusalText({ code: '42501', message: 'nope' }, "Couldn't merge")).toBe("Couldn't merge");
  });

  it('reads results and records leniently', () => {
    expect(mergeResultOf({ merge_id: 'g' })).toBeNull();
    expect(mergeRecordOf({ id: 'g', kept_id: 'k', merged_id: 'm', merged_at: '2027-01-05T09:00:00Z', undone_at: null })).toEqual({
      id: 'g', keptId: 'k', mergedId: 'm', mergedAt: '2027-01-05T09:00:00Z', undoneAt: null,
    });
    expect(mergeRecordOf({ id: 'g', kept_id: 'k', merged_id: 'm', merged_at: 'soon' })).toBeNull();
  });
});
