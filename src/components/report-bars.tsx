import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const BAR_HEIGHT = 72;

export type BarColumn = {
  /** Under the bar: "5 Jan". */
  label: string;
  /** Null: nothing to show (written as "–"). */
  value: number | null;
  /** Above the bar: "12", "78%". */
  text: string;
  /** For screen readers: "Week of 5 Jan: 12 completed". */
  accessibilityLabel: string;
  /** The period holding today: lighter, marked "so far". */
  current: boolean;
};

/**
 * One column per period, heights scaled to the largest value, the value above each bar. The
 * chosen column is outlined; tapping a column chooses it. Plain Views (no chart library): colour
 * is never the only signal, every column carries its number and label.
 */
export function ReportBars({
  columns,
  selected,
  onSelect,
}: {
  columns: BarColumn[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const theme = useTheme();
  const max = Math.max(0, ...columns.map((c) => c.value ?? 0));
  return (
    <View style={styles.row} role="radiogroup">
      {columns.map((c, i) => {
        const height = max > 0 && c.value ? Math.max(2, Math.round((c.value / max) * BAR_HEIGHT)) : 0;
        const chosen = i === selected;
        return (
          <Pressable
            key={i}
            role="radio"
            aria-checked={chosen}
            accessibilityLabel={c.current ? `${c.accessibilityLabel}, so far` : c.accessibilityLabel}
            onPress={() => onSelect(i)}
            style={[styles.column, { borderColor: chosen ? theme.accent : 'transparent' }]}>
            <ThemedText type="small" themeColor={c.value === null ? 'textSecondary' : 'text'} style={styles.value}>
              {c.text}
            </ThemedText>
            <View style={styles.track}>
              <View
                style={[
                  styles.bar,
                  { height, backgroundColor: theme.accent, opacity: c.current ? 0.4 : 1 },
                  // Current period: a dashed outline as well as the lighter fill.
                  c.current && height > 0 ? [styles.current, { borderColor: theme.accent }] : null,
                ]}
              />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.label} numberOfLines={1}>
              {c.label}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.soFar}>
              {c.current ? 'so far' : ' '}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.half,
  },
  column: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    paddingVertical: Spacing.one,
    borderWidth: 2,
    borderRadius: Spacing.two,
  },
  value: {
    fontSize: 12,
    lineHeight: 16,
  },
  track: {
    height: BAR_HEIGHT,
    width: '60%',
    justifyContent: 'flex-end',
  },
  bar: {
    width: '100%',
    borderTopLeftRadius: Spacing.one,
    borderTopRightRadius: Spacing.one,
  },
  current: {
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  label: {
    fontSize: 11,
    lineHeight: 14,
  },
  soFar: {
    fontSize: 10,
    lineHeight: 12,
  },
});
