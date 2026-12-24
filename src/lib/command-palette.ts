import { plain, queryWords } from '@/lib/search';

/** Whether every word of the query starts a word of the text, or appears in it (accents ignored). */
export function matchesQuery(text: string, query: string): boolean {
  const words = queryWords(query);
  if (words.length === 0) return true;
  const hay = plain(text);
  return words.every((w) => hay.includes(w));
}

/** Higher first: a text that starts with the query, then one with a word that does, then the rest. */
export function matchRank(text: string, query: string): number {
  const q = plain(query.trim());
  const hay = plain(text);
  if (!q) return 0;
  if (hay.startsWith(q)) return 2;
  if (hay.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q))) return 1;
  return 0;
}

/** The next active row for an arrow key, wrapping at both ends; -1 when there are no rows. */
export function moveActive(active: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (active < 0) return step === 1 ? 0 : count - 1;
  return (active + step + count) % count;
}

/** "⌘K" on a Mac, "Ctrl K" elsewhere. */
export function shortcutLabel(key: string, platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? `⌘${key}` : `Ctrl ${key}`;
}
