import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { WeekPlanView } from '@/components/week-plan-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTheme } from '@/hooks/use-theme';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Plan next 7 days (S-09): review, adjust and approve where the coming days' tasks go. */
export default function WeekPlanScreen() {
  const theme = useTheme();
  const now = useNow();

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <Pressable role="link" onPress={goBack}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ‹ Back
          </ThemedText>
        </Pressable>
        <ThemedView style={styles.header}>
          <ThemedText type="subtitle">Plan next 7 days</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Tasks placed by priority into each work day&apos;s free time. Approving sets each task&apos;s start day; times are a
            preview and re-flow each morning. Due dates never change.
          </ThemedText>
        </ThemedView>
        <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
          <WeekPlanView now={now} />
        </ScrollView>
        <UndoToast />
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
    gap: Spacing.three,
  },
  header: {
    gap: Spacing.half,
  },
  flex: {
    flex: 1,
  },
  content: {
    paddingBottom: Spacing.four,
  },
});
