import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { UpdateBanner } from '@/components/update-banner';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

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
      <Stack screenOptions={{ headerShown: false }} />
      <UpdateBanner />
    </ThemeProvider>
  );
}
