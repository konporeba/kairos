import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useEffect } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { LockGate } from '@/components/lock-gate';
import { OwnerSignIn } from '@/components/owner-sign-in';
import { ThemedView } from '@/components/themed-view';
import { UpdateBanner } from '@/components/update-banner';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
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

export default function RootLayout() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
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
            card: palette.background,
            text: palette.text,
          },
        }}>
        {/* Root gate: blank while the stored session is read, sign-in without one,
            then the iPhone Face ID lock (enrol / locked), then the app. */}
        {loading ? (
          <ThemedView style={{ flex: 1 }} />
        ) : session ? (
          <LockGate key={session.user.id} session={session} launchedSignedIn={launchedSignedIn}>
            <OwnerIdContext.Provider value={session.user.id}>
              <Stack screenOptions={{ headerShown: false }} />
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
