import type { ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, type RefreshControlProps, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Backdrop } from '@/components/backdrop';
import { CaptureBar } from '@/components/capture-bar';
import { SyncBanner } from '@/components/sync-banner';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { MaxContentWidth, Spacing } from '@/constants/theme';

/**
 * Shared frame of the task screens: backdrop, header, sync banner, scrolling content and the
 * capture composer pinned to the bottom (kept above the keyboard on iPhone), capturing into
 * `listId`.
 */
export function TaskScreen({
  header,
  children,
  listId = null,
  wide = false,
  tagIds,
  projectId = null,
  refreshControl,
}: {
  header: ReactNode;
  children: ReactNode;
  listId?: string | null;
  /** A wider page on a desktop window (the board, matrix and calendar). */
  wide?: boolean;
  /** Tags a capture here gets (on a tag's screen). */
  tagIds?: string[];
  /** The project a capture here joins (on a project's screen). */
  projectId?: string | null;
  /** Pull to refresh (iPhone; the web shows no pull). */
  refreshControl?: ReactElement<RefreshControlProps>;
}) {
  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.safeArea, wide && styles.wide]}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            refreshControl={refreshControl}>
            <View style={styles.top}>
              {header}
              <SyncBanner />
            </View>
            {children}
          </ScrollView>
          <View style={styles.bottom}>
            <UndoToast />
            <CaptureBar listId={listId} tagIds={tagIds} projectId={projectId} />
          </View>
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
  // The side padding sits inside the scroll view, so a row that scrolls sideways (habits) can run to the edges.
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
  },
  wide: {
    maxWidth: 1180,
  },
  bottom: {
    paddingHorizontal: Spacing.three + Spacing.one,
  },
  flex: {
    flex: 1,
  },
  top: {
    gap: Spacing.three,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.three,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingBottom: Spacing.four,
  },
});
