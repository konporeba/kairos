import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { WeekPlanView } from '@/components/week-plan-view';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Backdrop } from '@/components/backdrop';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Plan next 7 days (S-09): review, adjust and approve where the coming days' tasks go. */
export default function WeekPlanScreen() {
  const now = useNow();

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <BackButton label="Back" onPress={goBack} />
        <View style={styles.header}>
          <ScreenTitle kicker="Plan next 7 days" title="Your week, placed." marked="placed." />
          <ThemedText type="small" themeColor="textSecondary">
            Tasks placed by priority into each work day&apos;s free time. Approving sets each task&apos;s start day; times are a
            preview and re-flow each morning. Due dates never change.
          </ThemedText>
        </View>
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
