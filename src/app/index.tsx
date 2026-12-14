import { Link } from 'expo-router';
import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BuildVersion } from '@/components/build-version';
import { JobWarning } from '@/components/job-warning';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const dateLabel = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

export default function TodayScreen() {
  const theme = useTheme();
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ThemedView style={styles.header}>
          <ThemedView style={styles.topRow}>
            <ThemedText type="small" themeColor="textSecondary">
              {dateLabel.format(new Date())}
            </ThemedText>
            <Link href="/account">
              <ThemedText type="small" style={{ color: theme.accent }}>
                Account
              </ThemedText>
            </Link>
          </ThemedView>
          <ThemedText type="subtitle">Today</ThemedText>
        </ThemedView>

        <JobWarning />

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
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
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
