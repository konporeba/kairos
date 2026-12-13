import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { OwnerSignIn } from '@/components/owner-sign-in';
import { ThemedView } from '@/components/themed-view';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useOwnerSession } from '@/lib/session';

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
  const { session, loading } = useOwnerSession();

  return (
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
      {/* Root gate: blank while the stored session is read, sign-in without one, app otherwise. */}
      {loading ? (
        <ThemedView style={{ flex: 1 }} />
      ) : session ? (
        <Stack screenOptions={{ headerShown: false }} />
      ) : (
        <OwnerSignIn />
      )}
    </ThemeProvider>
  );
}
