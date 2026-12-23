// S-18: connected AI tools on Account, and how AI tool calls read in AI activity.
import { agentBatch, agentSummary, type AiChange, appendedNotes, canUndo, describeValue, fieldLabel, isAgentGroup, recentApplied, undoNote, withDeletedSubtasks } from '@/lib/ai-changes';
import { mcpUrl, mergeTools } from '@/lib/agent-tools';
jest.mock('@/lib/supabase', () => ({ supabase: {} }));
jest.mock('@/lib/supabase-env', () => ({ supabaseEnv: () => ({ url: 'https://abc.supabase.co/', anonKey: 'k' }) }));


const change = (id: string, extra: Partial<AiChange> = {}): AiChange => ({
  id, rowId: 'r1', field: 'due_date', before: '2027-01-12', after: '2027-01-15', confidence: null, model: 'agent', kind: 'applied',
  status: 'active', batchId: 'b1', createdAt: '2027-01-10T09:00:00Z', clientId: 'tool-1', clientName: 'Claude Code', fieldEditedAt: {}, fieldSource: {},
  ...extra,
});

describe('connected AI tools', () => {
  it('the MCP address is the project URL plus the function', () => {
    expect(mcpUrl()).toBe('https://abc.supabase.co/functions/v1/kairos-mcp');
  });

  it('merges grants with their last use, most recently used first', () => {
    const tools = mergeTools(
      [
        { client: { id: 'a', name: 'Claude Code' }, granted_at: '2027-01-01T00:00:00Z' },
        { client: { id: 'b', name: ' ' }, granted_at: '2027-01-05T00:00:00Z' },
        { client: { id: 'c', name: 'Cursor' }, granted_at: '2027-01-02T00:00:00Z' },
      ],
      [
        { client_id: 'a', client_name: 'Claude Code', last_used_at: '2027-01-09T00:00:00Z' },
        { client_id: 'b', client_name: 'claude.ai', last_used_at: '2027-01-08T00:00:00Z' },
        { client_id: 'gone', client_name: 'Revoked', last_used_at: '2027-01-10T00:00:00Z' },
      ],
    );
    expect(tools.map((t) => [t.name, t.lastUsedAt !== null])).toEqual([['Claude Code', true], ['claude.ai', true], ['Cursor', false]]);
  });
});

describe('the in-app chat (S-17)', () => {
  it('Kairos chat has a tools row but no OAuth grant, so Connected AI tools never lists it', () => {
    const tools = mergeTools(
      [{ client: { id: 'a', name: 'Claude Code' }, granted_at: '2027-01-01T00:00:00Z' }],
      [
        { client_id: 'a', client_name: 'Claude Code', last_used_at: '2027-01-09T00:00:00Z' },
        { client_id: 'kairos-chat', client_name: 'Kairos chat', last_used_at: '2027-01-10T00:00:00Z' },
      ],
    );
    expect(tools.map((t) => t.clientId)).toEqual(['a']);
  });

  it('a chat batch is an agent group named "Kairos chat" in AI activity', () => {
    const chat = { clientId: 'kairos-chat', clientName: 'Kairos chat', batchId: 'chat-1' };
    const groups = recentApplied([change('1', chat), change('2', { ...chat, rowId: 'r2' })]);
    expect(groups).toHaveLength(1);
    expect(isAgentGroup(groups[0])).toBe(true);
    const batch = agentBatch(groups[0]);
    expect(batch.clientName).toBe('Kairos chat');
    expect(`${batch.clientName} · ${agentSummary(batch)}`).toBe('Kairos chat · changed 2 tasks');
  });
});

describe('AI tool calls in AI activity', () => {
  it('a tool call is one group across tasks, named after the tool', () => {
    const groups = recentApplied([change('1'), change('2', { rowId: 'r2' }), change('3', { batchId: 'sort', clientId: null, clientName: null })]);
    const agent = groups.find(isAgentGroup)!;
    expect(agent.map((c) => c.id)).toEqual(['1', '2']);
    expect(agentSummary(agentBatch(agent))).toBe('changed 2 tasks');
    expect(groups.filter(isAgentGroup)).toHaveLength(1);
  });

  it('summaries say what the call did', () => {
    expect(agentSummary(agentBatch([change('1', { field: 'created' })]))).toBe('created a task');
    expect(agentSummary(agentBatch([change('1', { field: 'deleted_at' }), change('2', { rowId: 'r2', field: 'deleted_at' })]))).toBe('deleted 2 tasks');
    expect(agentSummary(agentBatch([change('1', { field: 'completed_at' }), change('2', { field: 'created', rowId: 'r2' })]))).toBe('changed 2 tasks');
  });

  it('undoing a deleted task covers the subtasks deleted in the same call, not others', () => {
    const changes = [
      change('p', { rowId: 'parent', field: 'deleted_at' }),
      change('s', { rowId: 'sub', field: 'deleted_at' }),
      change('x', { rowId: 'other-sub', field: 'deleted_at', batchId: 'b2' }),
    ];
    const tasks = [{ id: 'parent', parentId: null }, { id: 'sub', parentId: 'parent' }, { id: 'other-sub', parentId: 'parent' }];
    expect(withDeletedSubtasks(['p'], changes, tasks).sort()).toEqual(['p', 's']);
  });

  it('labels the fields tools change', () => {
    expect(fieldLabel('start_time')).toBe('Start time');
    expect(describeValue('start_time', '09:30:00', [], [])).toBe('09:30');
    expect(describeValue('duration_minutes', 45, [], [])).toBe('45 min');
    expect(describeValue('completed_at', '2027-01-10T09:00:00Z', [], [])).toBe('Done');
    expect(describeValue('deleted_at', null, [], [])).toBe('Not deleted');
  });

  it('shows a notes change as the start of the text (S-15)', () => {
    expect(fieldLabel('notes')).toBe('Notes');
    expect(describeValue('notes', '', [], [])).toBe('No notes');
    expect(appendedNotes('notes', 'Ask about the warranty', 'Ask about the warranty\n\nInvoice 42, due 5 Jan')).toBe('added “Invoice 42, due 5 Jan”');
    expect(appendedNotes('notes', '', 'New text')).toBeNull();
    expect(appendedNotes('notes', 'Old', 'Rewritten')).toBeNull();
    expect(appendedNotes('title', 'a', 'ab')).toBeNull();
    expect(describeValue('notes', 'Bring\n the invoice', [], [])).toBe('“Bring the invoice”');
    const long = describeValue('notes', 'a'.repeat(200), [], []);
    expect(long).toBe(`“${'a'.repeat(80)}…”`);
  });

  it("the app's own AI keeps its rule: any owner field means it was worked on", () => {
    const task = { deletedAt: null, completedAt: null, fieldSource: { title: 'owner' }, fieldEditedAt: { title: 'x', captured_at: 'x' }, capturedAt: 'x' };
    expect(canUndo(change('m', { field: 'created', clientId: null }), task as never)).toBe(false);
    expect(canUndo(change('t', { field: 'created' }), task as never)).toBe(true);
  });
});

describe('undoNote', () => {
  it('Undo all says how many were undone and how many were left', () => {
    expect(undoNote(14, 12, 2)).toBe('Undid 12 · 2 changed since, left as they are');
    expect(undoNote(5, 4, 1)).toBe('Undid 4 · 1 changed since, left as it is');
    expect(undoNote(3, 3, 0)).toBe('Undid 3');
  });

  it('one field undone says nothing, unless it was changed since', () => {
    expect(undoNote(1, 1, 0)).toBeNull();
    expect(undoNote(1, 0, 1)).toBe('This was changed since, so it was left as it is.');
  });
});
