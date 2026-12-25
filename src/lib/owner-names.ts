// The owner's own names (round three): which "waiting for" people are really the owner, so tasks
// a meeting gave the owner before Kairos knew their names can be made theirs. Folds names the way
// the meeting-notes reader does (supabase/functions/meeting-notes/extract.ts). Pure.
import type { Task } from '@/lib/tasks';

/** Lower case, no diacritics (ł as l), letters and digits only, single spaces. */
export function foldName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether `person` names the owner: one of `owners` in any case or spelling of diacritics, the
 * same first name with the same or a shortened last name ("Konrad P."), or the first name alone
 * of an owner's full name. The owner reviews the tasks before making them theirs.
 */
export function meansOwner(person: string, owners: string[]): boolean {
  const n = foldName(person);
  if (!n) return false;
  const folded = owners.map(foldName).filter(Boolean);
  if (folded.includes(n)) return true;
  const [first, ...rest] = n.split(' ');
  const last = rest.join(' ');
  return folded.some((o) => {
    const [of, ...or] = o.split(' ');
    const ol = or.join(' ');
    if (of !== first) return false;
    if (last === '') return ol !== '';
    return ol !== '' && (ol === last || ol.startsWith(last));
  });
}

/** Open tasks waiting for someone who is the owner. */
export function waitingForOwner<T extends Pick<Task, 'waitingFor' | 'completedAt' | 'deletedAt'>>(tasks: T[], owners: string[]): T[] {
  if (owners.length === 0) return [];
  return tasks.filter((t) => !t.completedAt && !t.deletedAt && t.waitingFor !== null && meansOwner(t.waitingFor, owners));
}
