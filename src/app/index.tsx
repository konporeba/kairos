import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BuildVersion } from '@/components/build-version';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';

const dateLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

export default function TodayScreen() {
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ThemedView style={styles.header}>
          <ThemedText type="small" themeColor="textSecondary">
            {dateLabel.format(new Date())}
          </ThemedText>
          <ThemedText type="subtitle">Today</ThemedText>
        </ThemedView>

        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">Nothing planned yet</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Capture and your AI-built day plan arrive in the next releases.
          </ThemedText>
        </ThemedView>

        <BuildVersion style={styles.version} />
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.four,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.half,
  },
  empty: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  version: {
    marginTop: 'auto',
    marginBottom: Spacing.three,
    textAlign: 'center',
  },
});
