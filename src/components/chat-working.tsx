import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * The chat's "working" line (S-17): three dots lighting up in turn, and the latest status line
 * from the server ("Searching your tasks for 'dentist'…"). The dots stay still under Reduce Motion.
 */
export function ChatWorking({ status }: { status: string | null }) {
  const theme = useTheme();
  const [dots] = useState(() => [0, 1, 2].map(() => new Animated.Value(0.3)));
  const [still, setStill] = useState(false);

  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => live && setStill(on))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (on) => setStill(on));
    return () => {
      live = false;
      sub?.remove();
    };
  }, []);

  useEffect(() => {
    if (still) {
      dots.forEach((d) => d.setValue(0.6));
      return;
    }
    const native = Platform.OS !== 'web';
    const pulse = (d: Animated.Value) =>
      Animated.sequence([
        Animated.timing(d, { toValue: 1, duration: 250, useNativeDriver: native }),
        Animated.timing(d, { toValue: 0.3, duration: 250, useNativeDriver: native }),
      ]);
    const loop = Animated.loop(Animated.stagger(180, dots.map(pulse)));
    loop.start();
    return () => loop.stop();
  }, [still, dots]);

  return (
    <View style={styles.row} accessibilityLiveRegion="polite" aria-live="polite" accessibilityLabel={status ?? 'Working'}>
      <View style={styles.dots}>
        {dots.map((d, i) => (
          <Animated.View key={i} style={[styles.dot, { backgroundColor: theme.textSecondary, opacity: d }]} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary" style={styles.text}>
        {status ?? 'Working…'}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.one },
  dots: { flexDirection: 'row', gap: Spacing.one },
  dot: { width: 6, height: 6, borderRadius: 3 },
  text: { flex: 1 },
});
