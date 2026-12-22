import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Choice } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { OlderHit } from '@/lib/search-api';
import { formatDay, localDay } from '@/lib/tasks';

/**
 * A search result completed longer ago than the device keeps (S-23): read-only, as the server
 * returned it. Tapping shows Reopen, which makes it an open task again (an owner edit, synced
 * like any other); once it syncs back it shows under Open and opens normally.
 */
export function OlderResultRow({ hit, now }: { hit: OlderHit; now: Date }) {
  const theme = useTheme();
  const { complete, sync } = useTasks();
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<'idle' | 'reopening' | 'reopened' | 'failed'>('idle');
  const completed = formatDay(localDay(new Date(hit.completedAt)), null, now);

  async function reopen() {
    setStatus('reopening');
    try {
      await complete(hit.id, false);
      setStatus('reopened');
      void sync();
    } catch {
      setStatus('failed');
    }
  }

  if (status === 'reopened') {
    return (
      <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
        <ThemedText type="small" themeColor="textSecondary" role="status">
          Reopened “{hit.title}” — it shows under Open once synced.
        </ThemedText>
      </View>
    );
  }

  return (
    <View style={[styles.row, { borderBottomColor: theme.backgroundSelected }]}>
      <Pressable
        role="button"
        aria-expanded={expanded}
        accessibilityLabel={`${hit.title}, completed ${completed}`}
        accessibilityHint={expanded ? 'Hides Reopen' : 'Shows Reopen'}
        onPress={() => setExpanded((e) => !e)}
        style={styles.main}>
        {hit.parentTitle ? (
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            ↳ {hit.parentTitle}
          </ThemedText>
        ) : null}
        <ThemedText style={[styles.done, { color: theme.textSecondary }]}>{hit.title}</ThemedText>
        <View style={styles.meta}>
          <ThemedText type="small" themeColor="textSecondary">
            ✓ Completed {completed}
          </ThemedText>
          {hit.listName ? (
            <ThemedText type="small" themeColor="textSecondary">
              {hit.listName}
            </ThemedText>
          ) : null}
          {hit.tagNames.map((name) => (
            <ThemedText key={name} type="small" themeColor="textSecondary">
              #{name}
            </ThemedText>
          ))}
        </View>
      </Pressable>
      {expanded ? (
        <View style={styles.actions}>
          <Choice
            label={status === 'reopening' ? 'Reopening…' : 'Reopen'}
            selected
            onPress={() => {
              if (status !== 'reopening') void reopen();
            }}
          />
          {status === 'failed' ? (
            <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
              Couldn’t reopen on this device. Try again.
            </ThemedText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: Spacing.two,
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  main: {
    gap: Spacing.one,
  },
  done: {
    textDecorationLine: 'line-through',
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});
