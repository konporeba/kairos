import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Card } from '@/components/card';
import { Spacing } from '@/constants/theme';

/**
 * Task rows grouped on one card with inset hairlines between them (the rows draw the lines;
 * the last one is tucked under the card's edge).
 */
export function TaskGroup({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <Card padded={false} style={[styles.card, style]}>
      <View style={styles.inner}>{children}</View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
    gap: 0,
  },
  inner: {
    paddingHorizontal: Spacing.three - 2,
    marginBottom: -1,
  },
});
