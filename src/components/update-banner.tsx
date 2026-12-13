import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { registerServiceWorker } from '@/lib/service-worker';

/**
 * "New version available — Reload". Mounting it registers the service worker (web
 * production builds only), which also applies a waiting update once at fresh launch.
 * Renders nothing until an update is waiting.
 */
export function UpdateBanner() {
  const [controls] = useState(registerServiceWorker);
  const [ready, setReady] = useState(false);
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => controls.onUpdateReady(() => setReady(true)), [controls]);

  if (!ready) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { bottom: insets.bottom + Spacing.three }]}>
      <View
        accessibilityRole="alert"
        style={[styles.banner, { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected }]}>
        <ThemedText type="small" style={styles.text}>
          New version available
        </ThemedText>
        <Pressable
          accessibilityRole="button"
          onPress={controls.applyUpdate}
          style={({ pressed }) => [styles.button, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}>
          <ThemedText type="smallBold" style={{ color: theme.background }}>
            Reload
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    alignItems: 'center',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    maxWidth: 480,
    width: '100%',
    paddingVertical: Spacing.two,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: 16,
    borderWidth: 1,
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.15)',
  },
  text: {
    flex: 1,
  },
  button: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: 12,
  },
});
