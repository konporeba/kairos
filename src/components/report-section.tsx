import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * One Reports section: a title, a one-line summary of the chosen period, the bars, the notes
 * and the AI takeaway below. Sections without data stay on the page with a plain note.
 */
export function ReportSection({
  title,
  icon,
  summary,
  children,
  note,
  takeaway,
}: {
  title: string;
  icon?: IconName;
  /** About the chosen period; omitted while the numbers are not there. */
  summary?: string | null;
  children?: ReactNode;
  /** A plain note, e.g. "Nothing completed yet". */
  note?: string | null;
  /** The AI takeaway slot (S-26 phase 4). */
  takeaway?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Card style={styles.box} role="region" accessibilityLabel={title}>
      <View style={styles.head}>
        {icon ? (
          <View style={[styles.icon, { backgroundColor: theme.accentSoft }]}>
            <Icon name={icon} size={16} color="accent" />
          </View>
        ) : null}
        <View style={styles.titles}>
          <ThemedText type="headline" role="heading">
            {title}
          </ThemedText>
          {summary ? (
            <ThemedText type="small" themeColor="textSecondary">
              {summary}
            </ThemedText>
          ) : null}
        </View>
      </View>
      {children}
      {note ? (
        <ThemedText type="small" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : null}
      {takeaway}
    </Card>
  );
}

/** "Needs a connection · Retry", for a section whose numbers come from the server. */
export function NeedsConnection({ loading, onRetry }: { loading: boolean; onRetry: () => void }) {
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
      <Button label="Retry" size="sm" variant="ghost" icon="redo" onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.three,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  icon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titles: {
    flex: 1,
    gap: 2,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.one,
    alignItems: 'center',
  },
});
