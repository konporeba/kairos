// Jev (TypeSafe AI's System One): fast classification with a confidence for every answer.
// One request per task asks only about the fields the owner left for the AI: the list (a
// choice over the owner's lists plus Inbox), each existing tag (a yes/no probability), and
// whether the task is important and urgent (the PRD's Eisenhower definitions).
// API: POST https://api.typesafe.ai/v1/systemone (docs.typesafe.ai/api/system-one).

import { notesLines } from './notes.ts';

export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
/** Pinned so a model update never changes behaviour unannounced. */
export const JEV_MODEL = 'jev-1.14.0';

export type Named = { id: string; name: string };

export type JevTask = {
  title: string;
  rawInput: string;
  dueDate: string | null;
  /** The owner's notes (S-15), cut for the prompt. */
  notes?: string | null;
};

/** Which fields to ask about (the ones the owner did not set). */
export type JevAsk = { list: boolean; tags: boolean; important: boolean; urgent: boolean };

type Question =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } };

export type JevRequest = {
  body: { model: string; state: string; questions: Record<string, Question> };
  /** Choice key → list id (null = Inbox). */
  listKeys: Map<string, string | null>;
  /** Question name → tag id. */
  tagKeys: Map<string, string>;
};

export type Choice<T> = { value: T; confidence: number };

export type JevResult = {
  model: string;
  list?: Choice<string | null>;
  tags?: { id: string; probability: number }[];
  important?: Choice<boolean>;
  urgent?: Choice<boolean>;
};

export class ProviderError extends Error {
  constructor(
    readonly provider: 'jev' | 'claude' | 'wispr',
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const YES_NO = (yes: string, no: string) => ({ yes, no });

/** The request for one task, or null when there is nothing to ask. */
export function buildJevRequest(task: JevTask, lists: Named[], tags: Named[], today: string, ask: JevAsk): JevRequest | null {
  const questions: Record<string, Question> = {};
  const listKeys = new Map<string, string | null>();
  const tagKeys = new Map<string, string>();

  if (ask.list && lists.length > 0) {
    const criteria: Record<string, string> = { inbox: 'Inbox: none of the lists below fits clearly' };
    listKeys.set('inbox', null);
    lists.slice(0, 254).forEach((l, i) => {
      criteria[`list_${i}`] = `The list "${l.name}"`;
      listKeys.set(`list_${i}`, l.id);
    });
    questions.list = {
      type: 'choice',
      instructions: 'Which of the owner\'s lists does this task belong in?',
      criteria,
    };
  }
  if (ask.tags) {
    tags.forEach((t, i) => {
      const name = `tag_${i}`;
      questions[name] = { type: 'noul', instructions: `Does the tag "${t.name}" describe this task?` };
      tagKeys.set(name, t.id);
    });
  }
  if (ask.important) {
    questions.important = {
      type: 'choice',
      instructions:
        'Is this task important? Important means a client or work commitment, or tied to an active project or goal.',
      criteria: YES_NO('Important', 'Not important'),
    };
  }
  if (ask.urgent) {
    questions.urgent = {
      type: 'choice',
      instructions:
        'Is this task urgent? Urgent means its deadline is within about 2 working days, a client or colleague set a hard deadline, or someone is waiting on the owner.',
      criteria: YES_NO('Urgent', 'Not urgent'),
    };
  }
  if (Object.keys(questions).length === 0) return null;

  const state = [
    `Today: ${today}`,
    `Task: ${task.title}`,
    task.rawInput.trim() !== task.title.trim() ? `Captured as: ${task.rawInput}` : null,
    `Due: ${task.dueDate ?? 'no date'}`,
    ...notesLines(task.notes),
  ]
    .filter((line) => line !== null)
    .join('\n');

  return { body: { model: JEV_MODEL, state, questions }, listKeys, tagKeys };
}

function probability(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new ProviderError('jev', 'Jev returned an invalid probability');
  }
  return value;
}

function choiceAnswer(answers: Record<string, unknown>, name: string): { choice: string; confidence: number } | undefined {
  const a = answers[name] as { type?: unknown; choice?: unknown; confidence?: unknown } | undefined;
  if (a === undefined) return undefined;
  if (a.type !== 'choice' || typeof a.choice !== 'string') throw new ProviderError('jev', `Jev answer "${name}" is not a choice`);
  return { choice: a.choice, confidence: probability(a.confidence) };
}

/** Reads Jev's reply into list ids, tag ids and yes/no values. Throws on a malformed reply. */
export function parseJevAnswers(json: unknown, request: JevRequest): JevResult {
  const reply = json as { model?: unknown; answers?: unknown } | null;
  if (!reply || typeof reply.answers !== 'object' || reply.answers === null) {
    throw new ProviderError('jev', 'Jev reply has no answers');
  }
  const answers = reply.answers as Record<string, unknown>;
  const result: JevResult = { model: typeof reply.model === 'string' ? reply.model : JEV_MODEL };
  const asked = request.body.questions;

  if (asked.list) {
    const a = choiceAnswer(answers, 'list');
    if (a) {
      if (!request.listKeys.has(a.choice)) throw new ProviderError('jev', 'Jev chose an unknown list');
      result.list = { value: request.listKeys.get(a.choice) ?? null, confidence: a.confidence };
    }
  }
  if (request.tagKeys.size > 0) {
    result.tags = [];
    for (const [name, id] of request.tagKeys) {
      const a = answers[name] as { type?: unknown; noul?: unknown } | undefined;
      if (a === undefined) continue;
      if (a.type !== 'noul') throw new ProviderError('jev', `Jev answer "${name}" is not yes/no`);
      result.tags.push({ id, probability: probability(a.noul) });
    }
  }
  for (const field of ['important', 'urgent'] as const) {
    if (!asked[field]) continue;
    const a = choiceAnswer(answers, field);
    if (!a) continue;
    if (a.choice !== 'yes' && a.choice !== 'no') throw new ProviderError('jev', `Jev answer "${field}" is not yes/no`);
    result[field] = { value: a.choice === 'yes', confidence: a.confidence };
  }
  return result;
}

/** Sends one request; throws ProviderError on a non-2xx reply, a timeout or a network failure. */
export async function callJev(
  apiKey: string | undefined,
  body: JevRequest['body'],
  { fetchImpl = fetch, timeoutMs = 8000 }: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<unknown> {
  if (!apiKey) throw new ProviderError('jev', 'TYPESAFE_API_KEY is not set');
  let response: Response;
  try {
    response = await fetchImpl(JEV_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ProviderError('jev', `Jev unreachable: ${error instanceof Error ? error.name : 'error'}`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const reason =
      response.status === 401 || response.status === 403
        ? 'key rejected'
        : response.status === 429
          ? 'rate limited'
          : response.status === 529
            ? 'overloaded'
            : 'request failed';
    throw new ProviderError('jev', `Jev ${reason} (HTTP ${response.status})`, response.status);
  }
  return await response.json();
}
