import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, type DimensionValue, Platform, StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** One placeholder shape that gently pulses while content loads (still under reduced motion). */
export function SkeletonBlock({ width = '100%', height = 14, radius = 7 }: { width?: DimensionValue; height?: number; radius?: number }) {
  const theme = useTheme();
  const [pulse] = useState(() => new Animated.Value(1));

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (!live || reduced) return;
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 0.45, duration: 750, useNativeDriver: Platform.OS !== 'web' }),
          Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: Platform.OS !== 'web' }),
        ]),
      );
      loop.start();
    });
    return () => {
      live = false;
      loop?.stop();
    };
  }, [pulse]);

  return <Animated.View style={{ width, height, borderRadius: radius, backgroundColor: theme.backgroundSelected, opacity: pulse }} />;
}

/** Placeholder task rows in a grouped card: a check circle, a title line and a meta line each. */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  const theme = useTheme();
  const widths: DimensionValue[] = ['72%', '54%', '64%', '46%'];
  return (
    <Card padded={false} style={styles.group} accessibilityLabel="Loading" role="progressbar">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={[styles.row, { borderBottomColor: i === count - 1 ? 'transparent' : theme.border }]}>
          <SkeletonBlock width={22} height={22} radius={11} />
          <View style={styles.lines}>
            <SkeletonBlock width={widths[i % widths.length]} height={14} />
            <SkeletonBlock width="30%" height={10} />
          </View>
        </View>
      ))}
    </Card>
  );
}

/** A card-sized placeholder: a ring and three lines, the shape of the Today card. */
export function SkeletonCard() {
  return (
    <Card style={styles.card} accessibilityLabel="Loading" role="progressbar">
      <View style={styles.cardTop}>
        <SkeletonBlock width={64} height={64} radius={32} />
        <View style={styles.lines}>
          <SkeletonBlock width="40%" height={10} />
          <SkeletonBlock width="60%" height={20} radius={8} />
          <SkeletonBlock width="30%" height={10} />
        </View>
      </View>
      <SkeletonBlock height={12} radius={6} />
    </Card>
  );
}

const styles = StyleSheet.create({
  group: {
    overflow: 'hidden',
    gap: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.three,
    borderBottomWidth: 1,
  },
  lines: {
    flex: 1,
    gap: Spacing.two,
  },
  card: {
    gap: Spacing.three,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
});
