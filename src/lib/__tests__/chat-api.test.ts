// The chat's stream reader and sender (S-17): events split across chunks arrive once each, the
// non-streaming fallback reads every line, and failures resolve as error results.
import type { ChatEvent } from '@/lib/chat';
import { readEvents, sendChat, type StreamResponse } from '@/lib/chat-api';

const mockSession = { current: { access_token: 'token-1' } as { access_token: string } | null };

jest.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: mockSession.current } }) } },
}));
jest.mock('@/lib/supabase-env', () => ({ supabaseEnv: () => ({ url: 'https://kairos.test', anonKey: 'anon-1' }) }));

const enc = new TextEncoder();
const status = { type: 'status', text: "Searching your tasks for 'dentist'…" };
const reply = { type: 'message', owner: { id: 'o1' }, reply: { id: 'r1', body: 'Done.' } };

function streamed(chunks: string[]): StreamResponse {
  const queue = chunks.map((c) => enc.encode(c));
  return {
    ok: true,
    status: 200,
    body: { getReader: () => ({ read: () => Promise.resolve(queue.length ? { done: false, value: queue.shift() } : { done: true }) }) },
    text: () => Promise.reject(new Error('already read')),
  };
}
const whole = (text: string, ok = true, statusCode = 200): StreamResponse => ({ ok, status: statusCode, body: null, text: () => Promise.resolve(text) });

describe('readEvents', () => {
  it('yields each event once when a line is split across chunks', async () => {
    const text = `${JSON.stringify(status)}\n${JSON.stringify(reply)}\n`;
    const seen: ChatEvent[] = [];
    const result = await readEvents(streamed([text.slice(0, 10), text.slice(10, 60), text.slice(60)]), (e) => seen.push(e));
    expect(seen.map((e) => e.type)).toEqual(['status', 'message']);
    expect(result).toEqual(reply);
  });

  it('splits a multi-byte character across chunks safely', async () => {
    const bytes = enc.encode(`${JSON.stringify(status)}\n${JSON.stringify(reply)}`);
    const cut = bytes.indexOf(0xe2) + 1; // inside the "…"
    const response: StreamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader: () => {
          const parts = [bytes.slice(0, cut), bytes.slice(cut)];
          return { read: () => Promise.resolve(parts.length ? { done: false, value: parts.shift() } : { done: true }) };
        },
      },
      text: () => Promise.reject(new Error('no')),
    };
    const seen: ChatEvent[] = [];
    await readEvents(response, (e) => seen.push(e));
    expect(seen[0]).toEqual(status);
  });

  it('reads the whole body when it cannot be streamed', async () => {
    const seen: ChatEvent[] = [];
    const result = await readEvents(whole(`${JSON.stringify(status)}\n${JSON.stringify(reply)}`), (e) => seen.push(e));
    expect(seen).toHaveLength(2);
    expect(result).toEqual(reply);
  });

  it('a stream ending without a final event is an error', async () => {
    const result = await readEvents(streamed([`${JSON.stringify(status)}\n`]), () => {});
    expect(result).toMatchObject({ type: 'error', code: 'server' });
  });

  it('maps HTTP refusals to error codes', async () => {
    await expect(readEvents(whole('{"error":"unauthorised"}', false, 401), () => {})).resolves.toMatchObject({ type: 'error', code: 'auth' });
    await expect(readEvents(whole('{"error":"No such message."}', false, 404), () => {})).resolves.toMatchObject({ code: 'not_found', text: 'No such message.' });
    await expect(readEvents(whole('not json', false, 409), () => {})).resolves.toMatchObject({ code: 'not_pending' });
    await expect(readEvents(whole('', false, 500), () => {})).resolves.toMatchObject({ code: 'server' });
  });
});

describe('sendChat', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    mockSession.current = { access_token: 'token-1' };
  });

  it("posts to task-chat with the owner's token and the publishable key", async () => {
    const calls: [string, RequestInit][] = [];
    globalThis.fetch = ((url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Promise.resolve(whole(JSON.stringify(reply)));
    }) as unknown as typeof fetch;
    const result = await sendChat({ taskId: null, message: 'hi' });
    expect(result).toEqual(reply);
    expect(calls[0][0]).toBe('https://kairos.test/functions/v1/task-chat');
    expect(calls[0][1].headers).toMatchObject({ Authorization: 'Bearer token-1', apikey: 'anon-1' });
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ taskId: null, message: 'hi' });
  });

  it('a network failure resolves as a network error', async () => {
    globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;
    await expect(sendChat({ taskId: null, message: 'hi' })).resolves.toMatchObject({ type: 'error', code: 'network' });
  });

  it('a 401 and a missing session resolve as auth errors', async () => {
    globalThis.fetch = (() => Promise.resolve(whole('{"error":"unauthorised"}', false, 401))) as unknown as typeof fetch;
    await expect(sendChat({ action: 'confirm', messageId: 'm1' })).resolves.toMatchObject({ code: 'auth' });
    mockSession.current = null;
    await expect(sendChat({ taskId: null, message: 'hi' })).resolves.toMatchObject({ code: 'auth' });
  });
});
