import { type AiPreview, createPreviewer, declinedFields, previewChips, previewRequest, type PreviewRequest } from '@/lib/ai-preview';
import { parseCapture } from '@/lib/capture-parser';

const NOW = new Date(2026, 11, 18, 10, 0);
const lists = [{ id: 'L-work', name: 'Work', folderId: null, deletedAt: null }];
const tags = [{ id: 'T-client', name: 'client', deletedAt: null }];
const none = { listId: null, tagIds: [] };

const req = (title: string): PreviewRequest => ({ title, rawInput: title, dueDate: null, ownerSet: [] });

describe('previewRequest', () => {
  it('needs at least 3 characters of title', () => {
    expect(previewRequest(parseCapture('ab', NOW), none)).toBeNull();
    expect(previewRequest(parseCapture('ab tomorrow', NOW), none)).toBeNull(); // the date is not title
    expect(previewRequest(parseCapture('call bob', NOW), none)).toEqual({ title: 'call bob', rawInput: 'call bob', dueDate: null, ownerSet: [] });
  });

  it('does not ask about what the text or the screen already set', () => {
    const parsed = parseCapture('call bob ~work #client !!!', NOW, [], lists as never, tags as never);
    expect(previewRequest(parsed, none)?.ownerSet).toEqual(['list_id', 'tag_ids', 'important', 'urgent']);
    expect(previewRequest(parseCapture('call bob', NOW), { listId: 'L-work', tagIds: [] })?.ownerSet).toEqual(['list_id']);
  });
});

describe('createPreviewer', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function setup() {
    const calls: { request: PreviewRequest; signal: AbortSignal; resolve: (p: AiPreview | null) => void }[] = [];
    const results: (AiPreview | null)[] = [];
    const previewer = createPreviewer({
      fetchPreview: (request, signal) => new Promise((resolve) => calls.push({ request, signal, resolve })),
      onResult: (p) => results.push(p),
    });
    return { calls, results, previewer };
  }
  const answer: AiPreview = { tags: [], important: { value: true, confidence: 0.95, kind: 'applied' } };

  it('waits for a pause in typing, then asks once', async () => {
    const { calls, results, previewer } = setup();
    previewer.update(req('cal'), true);
    jest.advanceTimersByTime(300);
    previewer.update(req('call'), true);
    jest.advanceTimersByTime(300);
    previewer.update(req('call bob'), true);
    expect(calls).toHaveLength(0);
    jest.advanceTimersByTime(600);
    expect(calls.map((c) => c.request.title)).toEqual(['call bob']);
    calls[0].resolve(answer);
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([answer]);
  });

  it('aborts the call in flight when the text changes, and ignores its late answer', async () => {
    const { calls, results, previewer } = setup();
    previewer.update(req('call bob'), true);
    jest.advanceTimersByTime(600);
    previewer.update(req('call bob re invoice'), true);
    expect(calls[0].signal.aborted).toBe(true);
    calls[0].resolve(answer);
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([]);
    jest.advanceTimersByTime(600);
    expect(calls).toHaveLength(2);
  });

  it('sends nothing for unchanged text or while offline, and clears when offline', async () => {
    const { calls, results, previewer } = setup();
    previewer.update(req('call bob'), true);
    jest.advanceTimersByTime(600);
    calls[0].resolve(answer);
    await Promise.resolve();
    await Promise.resolve();
    previewer.update(req('call bob'), true);
    jest.advanceTimersByTime(600);
    expect(calls).toHaveLength(1);
    previewer.update(req('call bob today'), false);
    jest.advanceTimersByTime(600);
    expect(calls).toHaveLength(1);
    expect(results).toEqual([answer, null]);
  });

  it('a failed call shows nothing', async () => {
    const results: (AiPreview | null)[] = [];
    const previewer = createPreviewer({ fetchPreview: () => Promise.reject(new Error('down')), onResult: (p) => results.push(p) });
    previewer.update(req('call bob'), true);
    jest.advanceTimersByTime(600);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([null]);
  });
});

describe('chips and removed chips', () => {
  const preview: AiPreview = {
    list: { id: 'L-work', confidence: 0.95, kind: 'applied' },
    tags: [
      { id: 'T-client', probability: 0.93, kind: 'applied' },
      { id: 'T-calls', probability: 0.7, kind: 'suggested' },
    ],
    important: { value: true, confidence: 0.8, kind: 'suggested' },
  };

  it('shows one chip per field value, without removed ones or fields the text sets', () => {
    expect(previewChips(preview, [], req('call bob')).map((c) => c.key)).toEqual(['list:L-work', 'tag:T-client', 'tag:T-calls', 'important']);
    expect(previewChips(preview, ['tag:T-calls'], req('call bob')).map((c) => c.key)).toEqual(['list:L-work', 'tag:T-client', 'important']);
    expect(previewChips(preview, [], { ...req('call bob'), ownerSet: ['list_id', 'tag_ids'] }).map((c) => c.key)).toEqual(['important']);
    expect(previewChips(null, [], req('call bob'))).toEqual([]);
  });

  it('a removed list or priority chip keeps that field empty as the owner\'s choice', () => {
    expect(declinedFields(preview, ['list:L-work', 'important'], req('call bob'))).toEqual({ list_id: null, important: null });
    expect(declinedFields(preview, [], req('call bob'))).toEqual({});
  });

  it('a removed tag chip makes the kept tag chips the owner\'s tags', () => {
    expect(declinedFields(preview, ['tag:T-calls'], req('call bob'))).toEqual({ tag_ids: ['T-client'] });
    expect(declinedFields(preview, ['tag:T-calls', 'tag:T-client'], req('call bob'))).toEqual({ tag_ids: [] });
  });
});
