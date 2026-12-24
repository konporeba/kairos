import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { fetchStorageUsed } from '@/lib/attachment-api';
import { storageSummary } from '@/lib/attachments';

/**
 * "Storage" on Account (S-15): how much the attachment files take of the Free plan's 1 GB, read
 * when Account opens; a warning from 800 MB. Removed files free their space 30 days later.
 */
export function StorageUsage() {
  const theme = useTheme();
  const [used, setUsed] = useState<number | null | 'loading'>('loading');

  useEffect(() => {
    let live = true;
    void fetchStorageUsed().then((bytes) => {
      if (live) setUsed(bytes);
    });
    return () => {
      live = false;
    };
  }, []);

  const summary = typeof used === 'number' ? storageSummary(used) : null;
  return (
    <View style={[styles.section, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Storage">
      <ThemedText type="smallBold">Storage</ThemedText>
      <ThemedText type="small" themeColor={summary ? undefined : 'textSecondary'}>
        {used === 'loading' ? 'Attachments: …' : summary ? summary.text : 'Attachments: couldn’t read the storage used right now.'}
      </ThemedText>
      {summary?.full ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          Storage is full: new attachments are refused until some are removed and their space comes back.
        </ThemedText>
      ) : summary?.warn ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          Nearly full. Remove attachments you no longer need to make room.
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary">
        Removed files free their space 30 days later.
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.one,
    padding: Spacing.three,
  },
});
