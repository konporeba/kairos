import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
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
        style={[styles.banner, { backgroundColor: theme.ink, borderColor: theme.ink }]}>
        <Icon name="sparkles" size={16} color={theme.onInk} />
        <ThemedText type="smallBold" style={[styles.text, { color: theme.onInk }]}>
          New version available
        </ThemedText>
        <Button label="Reload" icon="redo" size="sm" variant="accent" onPress={controls.applyUpdate} />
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
