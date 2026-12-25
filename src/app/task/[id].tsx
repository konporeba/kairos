import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Backdrop } from '@/components/backdrop';
import { TaskDetail } from '@/components/task-detail';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export default function TaskDetailScreen() {
  // focus=time: opened from the completion toast's "Other", to type how long it took (S-19).
  // breakdown=1: opened from a stuck prompt's "Break down" (S-21), with the breakdown open.
  const { id, focus, breakdown } = useLocalSearchParams<{ id: string; focus?: string; breakdown?: string }>();
  // The flag is taken from the address once, so a reload of the page does not open it again.
  useEffect(() => {
    if (breakdown === '1') router.setParams({ breakdown: undefined });
  }, [breakdown]);

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <TaskDetail
          key={id}
          id={id}
          focusTimeSpent={focus === 'time'}
          breakdown={breakdown === '1'}
          onClose={goBack}
          onOpen={(next) => router.replace({ pathname: '/task/[id]', params: { id: next } })}
        />
        <View style={styles.toast}>
          <UndoToast />
        </View>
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
  },
  toast: {
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.two,
  },
});
