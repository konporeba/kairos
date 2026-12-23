import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { OlderResultRow } from '@/components/older-result-row';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useOlderSearch } from '@/hooks/use-older-search';
import { useTasks } from '@/hooks/use-tasks';
import { type SearchField, type SearchHit, searchTasks } from '@/lib/search';
import { OLDER_LIMIT } from '@/lib/search-api';
import type { PendingTask } from '@/lib/tasks';

const FIELD_LABEL: Record<Exclude<SearchField, 'title'>, string> = {
  capture: 'capture text',
  notes: 'notes',
  keywords: 'keywords',
  checklist: 'checklist',
  attachment: 'attachment name',
  tag: 'tags',
  list: 'list name',
};

function HitRow({ hit, now }: { hit: SearchHit<PendingTask>; now: Date }) {
  return (
    <View>
      <TaskRow task={hit.task} now={now} />
      {hit.field !== 'title' ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.why}>
          Matched in {FIELD_LABEL[hit.field]}
        </ThemedText>
      ) : null}
    </View>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <ThemedText type="smallBold" themeColor="textSecondary" style={styles.heading}>
      {children}
    </ThemedText>
  );
}

/**
 * Search results (S-23): open and recently completed tasks from the device, at once and
 * offline too, then older completed tasks from the server when online. An older result the
 * device already shows (near the 7-day boundary) is listed once, from the device.
 */
export function SearchResults({ query }: { query: string }) {
  const { tasks, tags, lists, attachments, loaded } = useTasks();
  const now = useNow();
  const { open, completed } = useMemo(
    () => searchTasks(tasks, query, { tags, lists, attachments, now }),
    [tasks, tags, lists, attachments, query, now],
  );
  const older = useOlderSearch(query);
  const shown = useMemo(() => new Set([...open, ...completed].map((h) => h.task.id)), [open, completed]);
  const olderHits = (older.hits ?? []).filter((h) => !shown.has(h.id));
  const nothing = loaded && open.length === 0 && completed.length === 0 && olderHits.length === 0;

  return (
    <View>
      {open.length > 0 ? <Heading>Open</Heading> : null}
      {open.map((hit) => (
        <HitRow key={hit.task.id} hit={hit} now={now} />
      ))}
      {completed.length > 0 ? <Heading>Completed in the last 7 days</Heading> : null}
      {completed.map((hit) => (
        <HitRow key={hit.task.id} hit={hit} now={now} />
      ))}
      {olderHits.length > 0 ? <Heading>Older completed</Heading> : null}
      {olderHits.map((hit) => (
        <OlderResultRow key={hit.id} hit={hit} now={now} />
      ))}

      {nothing && older.state !== 'loading' ? (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">No tasks match “{query.trim()}”</ThemedText>
          {older.state === 'unavailable' ? (
            <ThemedText type="small" themeColor="textSecondary">
              Older completed tasks couldn’t be searched — you may be offline.
            </ThemedText>
          ) : null}
        </ThemedView>
      ) : (
        <View style={styles.status}>
          {older.state === 'loading' ? (
            <ThemedText type="small" themeColor="textSecondary" role="status">
              Searching older tasks…
            </ThemedText>
          ) : null}
          {older.state === 'unavailable' ? (
            <ThemedText type="small" themeColor="textSecondary" role="status">
              Couldn’t search older tasks — offline.
            </ThemedText>
          ) : null}
          {older.capped ? (
            <ThemedText type="small" themeColor="textSecondary">
              Showing the first {OLDER_LIMIT} — add a word to narrow it.
            </ThemedText>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: {
    paddingTop: Spacing.three,
  },
  why: {
    paddingLeft: Spacing.five,
    paddingBottom: Spacing.two,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  status: {
    gap: Spacing.one,
    paddingTop: Spacing.three,
  },
});
