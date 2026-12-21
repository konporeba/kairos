import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * One Reports section: a title, a one-line summary of the chosen period, the bars, the notes
 * and the AI takeaway below. Sections without data stay on the page with a plain note.
 */
export function ReportSection({
  title,
  summary,
  children,
  note,
  takeaway,
}: {
  title: string;
  /** About the chosen period; omitted while the numbers are not there. */
  summary?: string | null;
  children?: ReactNode;
  /** A plain note, e.g. "Nothing completed yet". */
  note?: string | null;
  /** The AI takeaway slot (S-26 phase 4). */
  takeaway?: ReactNode;
}) {
  return (
    <ThemedView type="backgroundElement" style={styles.box} role="region" accessibilityLabel={title}>
      <ThemedText type="smallBold" role="heading">
        {title}
      </ThemedText>
      {summary ? <ThemedText type="small">{summary}</ThemedText> : null}
      {children}
      {note ? (
        <ThemedText type="small" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : null}
      {takeaway}
    </ThemedView>
  );
}

/** "Needs a connection · Retry", for a section whose numbers come from the server. */
export function NeedsConnection({ loading, onRetry }: { loading: boolean; onRetry: () => void }) {
  const theme = useTheme();
  if (loading) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        Loading…
      </ThemedText>
    );
  }
  return (
    <View style={styles.row}>
      <ThemedText type="small" themeColor="textSecondary">
        Needs a connection ·
      </ThemedText>
      <Pressable role="button" onPress={onRetry} hitSlop={6}>
        <ThemedText type="small" style={{ color: theme.accent }}>
          Retry
        </ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.one,
    alignItems: 'center',
  },
});
