import type { ReactElement, ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, type RefreshControlProps, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Backdrop } from '@/components/backdrop';
import { CaptureBar } from '@/components/capture-bar';
import { SyncBanner } from '@/components/sync-banner';
import { ThemedView } from '@/components/themed-view';
import { UndoToast } from '@/components/undo-toast';
import { Spacing } from '@/constants/theme';
import { usePaneWidth } from '@/hooks/use-pane-width';
import { useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

/**
 * Shared frame of the task screens: backdrop, header, sync banner, scrolling content and the
 * capture composer, capturing into `listId`. The composer sits at the bottom (kept above the
 * keyboard on iPhone), or under the header with `capture="top"` (the Tasks tab on a wide
 * window, like TickTick on the web). `aside` is a column at the left (the list navigation);
 * `detail` a column at the right (the open task, TickTick's third column), as wide as the owner
 * drags its edge (kept on this device). Pages use the window's full width.
 */
export function TaskScreen({
  header,
  children,
  listId = null,
  wide = false,
  tagIds,
  projectId = null,
  refreshControl,
  capture = 'bottom',
  capturePlaceholder,
  dueTomorrow = false,
  aside,
  detail,
  fill = false,
}: {
  header: ReactNode;
  children: ReactNode;
  listId?: string | null;
  /** The window's full width on a desktop (the board, matrix and calendar). */
  wide?: boolean;
  /** No page scroll: the content fills the height under the header and scrolls inside (the matrix's quadrants). */
  fill?: boolean;
  /** Tags a capture here gets (on a tag's screen). */
  tagIds?: string[];
  /** The project a capture here joins (on a project's screen). */
  projectId?: string | null;
  /** Pull to refresh (iPhone; the web shows no pull). */
  refreshControl?: ReactElement<RefreshControlProps>;
  capture?: 'bottom' | 'top' | 'none';
  capturePlaceholder?: string;
  /** Captured here: due tomorrow unless the text names a date (the Tomorrow list). */
  dueTomorrow?: boolean;
  aside?: ReactNode;
  detail?: ReactNode;
}) {
  const theme = useTheme();
  const window = useWindowDimensions().width;
  const { width: paneWidth, handle: paneHandle } = usePaneWidth('kairos-detail-width', 480, 380, Math.min(900, window * 0.55));
  const bar = <CaptureBar listId={listId} tagIds={tagIds} projectId={projectId} placeholder={capturePlaceholder} dueTomorrow={dueTomorrow} />;
  const main = (
    <SafeAreaView edges={aside ? ['top', 'right'] : ['top', 'left', 'right']} style={[styles.safeArea, wide && styles.wide]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {fill ? (
          <View style={[styles.flex, styles.content]}>
            <View style={styles.top}>
              {header}
              <SyncBanner />
              {capture === 'top' ? bar : null}
            </View>
            <View style={styles.flex}>{children}</View>
          </View>
        ) : (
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
              {capture === 'top' ? bar : null}
            </View>
            {children}
          </ScrollView>
        )}
        <View style={styles.bottom}>
          <UndoToast />
          {capture === 'bottom' ? bar : null}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      {aside ? (
        <>
          <SafeAreaView
            edges={['top', 'left']}
            style={[
              styles.aside,
              {
                borderRightColor: theme.border,
                backgroundColor: theme.backgroundElement,
              },
            ]}>
            {aside}
          </SafeAreaView>
          <View style={styles.mainColumn}>{main}</View>
          {detail ? (
            <SafeAreaView edges={['top', 'right']} style={[styles.detail, { width: paneWidth, borderLeftColor: theme.border, backgroundColor: theme.background }]}>
              {detail}
              <View
                ref={paneHandle}
                role="separator"
                aria-orientation="vertical"
                aria-label="Drag to resize the task pane"
                style={[styles.handle, webOnly<ViewStyle>({ cursor: 'col-resize', touchAction: 'none' })]}
              />
            </SafeAreaView>
          ) : null}
        </>
      ) : (
        main
      )}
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
  },
  wide: {
    maxWidth: '100%',
  },
  aside: {
    width: 272,
    borderRightWidth: 1,
    paddingTop: Spacing.two,
  },
  detail: {
    borderLeftWidth: 1,
  },
  // The detail pane's left edge, a few pixels to grab.
  handle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -4,
    width: 8,
    zIndex: 5,
  },
  mainColumn: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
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
