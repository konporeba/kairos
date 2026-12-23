// Chat helpers (S-17): reply states, Undo's change ids, proposal lines, titles, texts and how a
// request's result lands in the conversation.
import { allUndone, CAP_TEXT, type ChatMessage, chatTitle, errorText, OFFLINE_TEXT, proposalLines, replyState, retryOf, undoIdsFor, withResult } from '@/lib/chat';

function msg(id: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id, task_id: null, role: 'assistant', body: id, status: 'done', choices: null, proposal: null, proposal_status: null,
    batch_ids: [], picked_task_ids: null, created_at: '2027-01-11T09:00:00Z', ...extra,
  };
}
const proposal = { steps: [], task_count: 3, summary: 'Move 3 tasks', tasks: [] };

describe('replyState', () => {
  it('names what a reply shows', () => {
    expect(replyState(msg('a'))).toBe('done');
    expect(replyState(msg('a', { status: 'failed' }))).toBe('failed');
    expect(replyState(msg('a', { choices: [{ label: 'x', task_ids: ['t'] }] }))).toBe('choices');
    expect(replyState(msg('a', { proposal, proposal_status: 'pending' }))).toBe('proposal-pending');
    expect(replyState(msg('a', { proposal, proposal_status: 'confirmed' }))).toBe('confirmed');
    expect(replyState(msg('a', { proposal, proposal_status: 'cancelled' }))).toBe('cancelled');
    expect(replyState(msg('a', { proposal, proposal_status: 'failed' }))).toBe('proposal-failed');
  });
});

describe('undoIdsFor', () => {
  it("returns the active applied changes of the reply's batches only", () => {
    const changes = [
      { id: 'c1', batchId: 'b1', kind: 'applied' as const, status: 'active' as const },
      { id: 'c2', batchId: 'b2', kind: 'applied' as const, status: 'active' as const },
      { id: 'c3', batchId: 'b1', kind: 'applied' as const, status: 'undone' as const },
      { id: 'c4', batchId: 'b3', kind: 'applied' as const, status: 'active' as const },
      { id: 'c5', batchId: null, kind: 'applied' as const, status: 'active' as const },
      { id: 'c6', batchId: 'b1', kind: 'suggested' as const, status: 'active' as const },
    ];
    expect(undoIdsFor({ batch_ids: ['b1', 'b2'] }, changes)).toEqual(['c1', 'c2']);
    expect(undoIdsFor({ batch_ids: [] }, changes)).toEqual([]);
  });
});

describe('proposalLines', () => {
  it('shows the first 10 tasks, then how many more', () => {
    const tasks = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}` }));
    expect(proposalLines({ tasks, task_count: 63 })).toEqual([...tasks.map((t) => t.title), 'and 53 more']);
    expect(proposalLines({ tasks: tasks.slice(0, 2), task_count: 2 })).toEqual(['Task 0', 'Task 1']);
  });
});

describe('texts', () => {
  it('titles the general and a task chat', () => {
    expect(chatTitle(null)).toBe('Chat');
    expect(chatTitle({ title: 'Book dentist' })).toBe('Chat · Book dentist');
  });
  it('words the cap, offline and failures', () => {
    expect(OFFLINE_TEXT).toBe('Chat needs a connection');
    expect(errorText({ type: 'error', code: 'cap', text: 'x' })).toBe(CAP_TEXT);
    expect(CAP_TEXT).toBe("Today's 100 chat messages are used up. Chat again tomorrow.");
    expect(errorText({ type: 'error', code: 'network', text: 'x' })).toMatch(/Check the connection/);
    expect(errorText({ type: 'error', code: 'provider', text: 'The AI service was unavailable.' })).toMatch(/unavailable/);
  });
});

describe('withResult', () => {
  it('replaces the pending owner message with the saved one and adds the reply', () => {
    const before = [msg('r0'), msg('pending', { role: 'owner' })];
    const after = withResult(before, 'pending', { type: 'message', owner: msg('o1', { role: 'owner' }), reply: msg('r1') });
    expect(after.map((m) => m.id)).toEqual(['r0', 'o1', 'r1']);
  });
  it('drops the pending message when nothing was saved (cap, network)', () => {
    expect(withResult([msg('pending', { role: 'owner' })], 'pending', { type: 'error', code: 'cap', text: CAP_TEXT })).toEqual([]);
  });
  it('keeps a failed reply with what it applied', () => {
    const after = withResult([msg('pending', { role: 'owner' })], 'pending', {
      type: 'error', code: 'provider', text: 'x', owner: msg('o1', { role: 'owner' }), applied: msg('r1', { status: 'failed', batch_ids: ['b1'] }),
    });
    expect(after.map((m) => [m.id, m.status])).toEqual([['o1', 'done'], ['r1', 'failed']]);
  });
  it('updates a confirmed reply in place', () => {
    const after = withResult([msg('o1', { role: 'owner' }), msg('r1', { proposal, proposal_status: 'pending' })], null, {
      type: 'message', reply: msg('r1', { proposal, proposal_status: 'confirmed', batch_ids: ['b1'] }),
    });
    expect(after.map((m) => [m.id, m.proposal_status])).toEqual([['o1', null], ['r1', 'confirmed']]);
  });
});

describe('retryOf', () => {
  it('finds the owner message a failed reply answered', () => {
    const list = [msg('o1', { role: 'owner', body: 'first' }), msg('r1'), msg('o2', { role: 'owner', body: 'second' }), msg('r2', { status: 'failed' })];
    expect(retryOf(list, 'r2')?.body).toBe('second');
    expect(retryOf([msg('r9')], 'r9')).toBeNull();
  });
});

describe('allUndone', () => {
  const row = (batchId: string, status: 'active' | 'undone') => ({ batchId, kind: 'applied' as const, status });
  it('is true only when the batches are on the device and none is active', () => {
    expect(allUndone({ batch_ids: ['b1'] }, [row('b1', 'undone')])).toBe(true);
    expect(allUndone({ batch_ids: ['b1'] }, [row('b1', 'undone'), row('b1', 'active')])).toBe(false);
    expect(allUndone({ batch_ids: ['b1'] }, [])).toBe(false);
    expect(allUndone({ batch_ids: [] }, [row('b1', 'undone')])).toBe(false);
  });
});
