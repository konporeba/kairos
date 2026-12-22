import { useEffect, useState } from 'react';

import { queryWords } from '@/lib/search';
import { OLDER_LIMIT, type OlderHit, searchOlderCompleted } from '@/lib/search-api';

/** Wait this long after the last keystroke before asking the server. */
export const OLDER_DEBOUNCE_MS = 400;

export type OlderSearchState = 'idle' | 'loading' | 'done' | 'unavailable';

export type OlderSearch = {
  hits: OlderHit[] | null;
  state: OlderSearchState;
  /** A full page came back: there may be more older matches than shown. */
  capped: boolean;
};

const IDLE: OlderSearch = { hits: null, state: 'idle', capped: false };

/** The query as the server sees it: its plain words, or null when too short to send (under 2 characters). */
export function olderQueryOf(query: string): string | null {
  const words = queryWords(query);
  return words.join('').length >= 2 ? words.join(' ') : null;
}

/**
 * Older completed tasks for a query (S-23), from the server: asked 400 ms after the query last
 * changed, online only. Only the answer for the current query is kept; an earlier one arriving
 * late is dropped (its request is aborted when the query changes).
 */
export function useOlderSearch(query: string): OlderSearch {
  const sent = olderQueryOf(query);
  const [result, setResult] = useState<{ query: string; search: OlderSearch } | null>(null);

  useEffect(() => {
    if (sent === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchOlderCompleted(sent, controller.signal).then((hits) => {
        if (controller.signal.aborted) return;
        setResult({
          query: sent,
          search: hits
            ? { hits, state: 'done', capped: hits.length >= OLDER_LIMIT }
            : { hits: null, state: 'unavailable', capped: false },
        });
      });
    }, OLDER_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sent]);

  if (sent === null) return IDLE;
  if (result?.query !== sent) return { hits: null, state: 'loading', capped: false };
  return result.search;
}
