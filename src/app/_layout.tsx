import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { type ReactNode, useEffect } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { CommandPalette } from '@/components/command-palette';
import { TaskMenuHost } from '@/components/task-menu';
import { TaskPeekHost } from '@/components/task-peek';
import { LockGate } from '@/components/lock-gate';
import { OwnerSignIn } from '@/components/owner-sign-in';
import { ThemedView } from '@/components/themed-view';
import { UpdateBanner } from '@/components/update-banner';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { usePushRefresh } from '@/hooks/use-push-refresh';
import { OwnerIdContext, useOwnerSession } from '@/lib/session';

/**
 * Tells public/index.html the app mounted, so its "Kairos couldn't load" fallback
 * (revealed after a timeout) never shows once React is running.
 */
function useSignalMounted() {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const w = globalThis as typeof globalThis & { __KAIROS_MOUNTED__?: boolean };
    w.__KAIROS_MOUNTED__ = true;
    globalThis.document?.getElementById('kairos-fallback')?.remove();
  }, []);
}

/** Runs only inside the signed-in, unlocked app. */
function SignedIn({ children }: { children: ReactNode }) {
  usePushRefresh();
  return children;
}

export default function RootLayout() {
  const scheme = useColorScheme();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const palette = Colors[scheme];
  useSignalMounted();
  const { session, loading, launchedSignedIn } = useOwnerSession();

  return (
    // Gesture root for drag on the Views tab (S-08); required on native, harmless on web.
    <GestureHandlerRootView style={styles.root}>
      <ThemeProvider
        value={{
          ...base,
          colors: {
            ...base.colors,
            primary: palette.accent,
            background: palette.background,
            card: palette.backgroundElement,
            text: palette.text,
            border: palette.border,
          },
        }}>
        {/* Root gate: blank while the stored session is read, sign-in without one,
            then the iPhone Face ID lock (enrol / locked), then the app. */}
        {loading ? (
          <ThemedView style={{ flex: 1 }} />
        ) : session ? (
          <LockGate key={session.user.id} session={session} launchedSignedIn={launchedSignedIn}>
            <OwnerIdContext.Provider value={session.user.id}>
              <SignedIn>
                <Stack screenOptions={{ headerShown: false }} />
                {/* ⌘K / Ctrl K and the single-key shortcuts (web). */}
                <CommandPalette />
                {/* TickTick's row menu (long-press or right-click a task). */}
                <TaskMenuHost />
                {/* A task opened on a wide window floats over the screen (TickTick's popover). */}
                <TaskPeekHost />
              </SignedIn>
            </OwnerIdContext.Provider>
          </LockGate>
        ) : (
          <OwnerSignIn />
        )}
        {/* Update prompt stays reachable on every screen, including sign-in and lock. */}
        <UpdateBanner />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
