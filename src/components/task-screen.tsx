import type { ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, type RefreshControlProps, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CaptureBar } from '@/components/capture-bar';
import { SyncBanner } from '@/components/sync-banner';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { MaxContentWidth, Spacing } from '@/constants/theme';

/**
 * Shared frame of the task screens: header, sync banner, scrolling content and the capture
 * field pinned to the bottom (kept above the keyboard on iPhone), capturing into `listId`.
 */
export function TaskScreen({
  header,
  children,
  listId = null,
  tagIds,
  projectId = null,
  refreshControl,
}: {
  header: ReactNode;
  children: ReactNode;
  listId?: string | null;
  /** Tags a capture here gets (on a tag's screen). */
  tagIds?: string[];
  /** The project a capture here joins (on a project's screen). */
  projectId?: string | null;
  /** Pull to refresh (iPhone; the web shows no pull). */
  refreshControl?: ReactElement<RefreshControlProps>;
}) {
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ThemedView style={styles.top}>
            {header}
            <SyncBanner />
          </ThemedView>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            refreshControl={refreshControl}>
            {children}
          </ScrollView>
          <UndoToast />
          <CaptureBar listId={listId} tagIds={tagIds} projectId={projectId} />
        </KeyboardAvoidingView>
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
  },
  flex: {
    flex: 1,
  },
  top: {
    gap: Spacing.three,
    paddingBottom: Spacing.three,
  },
  content: {
    flexGrow: 1,
    paddingBottom: Spacing.three,
  },
});
