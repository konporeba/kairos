import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { Spacing } from '@/constants/theme';

/** Window width from which a page's sections sit in two columns. */
export const TWO_COLUMNS = 1100;

/**
 * A page's sections in two columns on a wide window (the page uses the full width), stacked in
 * reading order (left, then right) on narrower ones.
 */
export function TwoColumns({ left, right, gap = Spacing.three }: { left: ReactNode; right: ReactNode; gap?: number }) {
  const wide = useWindowDimensions().width >= TWO_COLUMNS;
  if (!wide) {
    return (
      <>
        {left}
        {right}
      </>
    );
  }
  return (
    <View style={[styles.row, { gap }]}>
      <View style={[styles.column, { gap }]}>{left}</View>
      <View style={[styles.column, { gap }]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  column: {
    flex: 1,
    minWidth: 0,
  },
});
