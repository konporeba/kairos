// Task search (S-23, FR-014): the rules for the device's half. A query matches a task when every
// query word is the start of some word in the task's searchable text, ignoring case and accents
// ("piecyk gaz" finds "Umówić serwis piecyka gazowego", "zolty" finds "żółty"). The server's
// public.search_completed_tasks applies the same rules to older completed tasks; keep them in step.
// Known difference: the server's unaccent also folds letters NFD leaves alone (ß → ss, ø → o,
// æ → ae), so those match more loosely among older results. Polish letters fold the same on both.
// Pure: no storage or network.
import type { TaskAttachment } from '@/lib/attachments';
import { type List, liveListId, liveListIds } from '@/lib/lists';
import type { Tag } from '@/lib/tags';
import { isCurrentTask, type Task } from '@/lib/tasks';

/** Lower case without accents, so "zolw" finds "Żółw" (ł has no decomposition, so it is mapped by hand). */
export function plain(text: string): string {
  return text.toLocaleLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}/gu, '');
}

/** Plain words of a text: split on anything that is not a letter or digit ("e-mail" → e, mail). */
function wordsOf(text: string): string[] {
  return plain(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
}

/** The words of a query, plain, without duplicates; none for an empty or punctuation-only query. */
export function queryWords(query: string): string[] {
  return [...new Set(wordsOf(query))];
}

/** Where a task matched, in the order a non-title hit is reported. */
export type SearchField = 'title' | 'capture' | 'notes' | 'keywords' | 'checklist' | 'attachment' | 'tag' | 'list';

export type TaskMatch = {
  /** Every query word matches in the title alone. */
  titleHit: boolean;
  /** 'title' for a title hit; otherwise the first field holding a word the title lacks. */
  field: SearchField;
};

export type SearchHit<T extends Task = Task> = TaskMatch & { task: T };

/** Attachments are optional: without them, attachment names are not searched. */
export type SearchContext = { tags: Tag[]; lists: List[]; attachments?: readonly TaskAttachment[] };

type OwnWords = { title: string[]; capture: string[]; notes: string[]; keywords: string[]; checklist: string[] };

// A task's own words, worked out once per task object (the engine replaces objects on change).
const ownWordsCache = new WeakMap<Task, OwnWords>();

function ownWords(task: Task): OwnWords {
  let words = ownWordsCache.get(task);
  if (!words) {
    words = {
      title: wordsOf(task.title),
      capture: wordsOf(task.rawInput ?? ''),
      notes: wordsOf(task.notes ?? ''),
      keywords: (task.keywords ?? []).flatMap(wordsOf),
      checklist: (task.checklist ?? []).flatMap((i) => wordsOf(i.text)),
    };
    ownWordsCache.set(task, words);
  }
  return words;
}

const hasPrefix = (words: string[], query: string) => words.some((w) => w.startsWith(query));

/** Names, as words, of live tags, lists and attachments (by task), for one search. */
type NameWords = { tag: Map<string, string[]>; list: Map<string, string[]>; attachment: Map<string, string[]>; liveListIds: Set<string> };

function nameWords({ tags, lists, attachments = [] }: SearchContext): NameWords {
  const attachment = new Map<string, string[]>();
  for (const a of attachments) {
    if (a.removedAt !== null || a.purgedAt !== null) continue;
    attachment.set(a.taskId, [...(attachment.get(a.taskId) ?? []), ...wordsOf(a.name)]);
  }
  return {
    tag: new Map(tags.filter((t) => t.deletedAt === null).map((t) => [t.id, wordsOf(t.name)])),
    list: new Map(lists.filter((l) => l.deletedAt === null).map((l) => [l.id, wordsOf(l.name)])),
    attachment,
    liveListIds: liveListIds(lists),
  };
}

function matchWith(task: Task, words: string[], names: NameWords): TaskMatch | null {
  if (words.length === 0) return null;
  const own = ownWords(task);
  const listId = liveListId(task, names.liveListIds);
  const fields: [SearchField, string[]][] = [
    ['title', own.title],
    ['capture', own.capture],
    ['notes', own.notes],
    ['keywords', own.keywords],
    ['checklist', own.checklist],
    ['attachment', names.attachment.get(task.id) ?? []], // live attachments only
    ['tag', (task.tagIds ?? []).flatMap((id) => names.tag.get(id) ?? [])], // live tags only
    ['list', listId ? (names.list.get(listId) ?? []) : []],
  ];
  if (!words.every((q) => fields.some(([, w]) => hasPrefix(w, q)))) return null;
  const missingFromTitle = words.filter((q) => !hasPrefix(own.title, q));
  if (missingFromTitle.length === 0) return { titleHit: true, field: 'title' };
  const field = fields.slice(1).find(([, w]) => missingFromTitle.some((q) => hasPrefix(w, q)))![0];
  return { titleHit: false, field };
}

/** Whether a task matches the query words, and where; null when it doesn't (or there are no words). */
export function matchTask(task: Task, words: string[], context: SearchContext): TaskMatch | null {
  return matchWith(task, words, nameWords(context));
}

/** Title hits first, then due date soonest (undated last), then newest capture, then id. */
function byRank(a: SearchHit, b: SearchHit): number {
  if (a.titleHit !== b.titleHit) return a.titleHit ? -1 : 1;
  const ad = a.task.dueDate;
  const bd = b.task.dueDate;
  if (ad !== bd) {
    if (ad === null) return 1;
    if (bd === null) return -1;
    return ad < bd ? -1 : 1;
  }
  if (a.task.capturedAt !== b.task.capturedAt) return a.task.capturedAt > b.task.capturedAt ? -1 : 1;
  return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
}

/**
 * The device's results for a query: open tasks and those completed in the last 7 days (what the
 * device shows), subtasks included, deleted tasks never. Tasks completed earlier come from the server.
 */
export function searchTasks<T extends Task>(
  tasks: readonly T[],
  query: string,
  { tags, lists, attachments, now }: SearchContext & { now: Date },
): { open: SearchHit<T>[]; completed: SearchHit<T>[] } {
  const words = queryWords(query);
  if (words.length === 0) return { open: [], completed: [] };
  const names = nameWords({ tags, lists, attachments });
  const open: SearchHit<T>[] = [];
  const completed: SearchHit<T>[] = [];
  for (const task of tasks) {
    if (task.deletedAt !== null || !isCurrentTask(task, now)) continue;
    const match = matchWith(task, words, names);
    if (!match) continue;
    (task.completedAt === null ? open : completed).push({ ...match, task });
  }
  open.sort(byRank);
  completed.sort(byRank);
  return { open, completed };
}
