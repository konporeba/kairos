import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const BAR_HEIGHT = 88;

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
 * chosen column is highlighted; tapping a column chooses it. Plain Views (no chart library): colour
 * is never the only signal, every column carries its number and label.
 */
export function ReportBars({
  columns,
  selected,
  onSelect,
  tone = 'accent',
}: {
  /** The bar colour: accent for work done, warning for slips. */
  tone?: 'accent' | 'warning' | 'q2';
  columns: BarColumn[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const theme = useTheme();
  const max = Math.max(0, ...columns.map((c) => c.value ?? 0));
  const parts = columns.map((c) => splitLabel(c.label));
  return (
    <View style={styles.row} role="radiogroup">
      {columns.map((c, i) => {
        const height = max > 0 && c.value ? Math.max(4, Math.round((c.value / max) * BAR_HEIGHT)) : 0;
        const chosen = i === selected;
        const { top, month } = parts[i];
        // The month is written once, under the first column of each month.
        const sub = c.current ? 'so far' : month && (i === 0 || parts[i - 1].month !== month) ? month : '\u00a0';
        return (
          <Pressable
            key={i}
            role="radio"
            aria-checked={chosen}
            accessibilityLabel={c.current ? `${c.accessibilityLabel}, so far` : c.accessibilityLabel}
            onPress={() => onSelect(i)}
            style={(state) => [
              styles.column,
              { backgroundColor: chosen ? theme.backgroundSelected : 'transparent' },
              (state as { hovered?: boolean }).hovered && !chosen ? { backgroundColor: theme.backgroundSelected, opacity: 0.85 } : null,
            ]}>
            <ThemedText
              type="mono"
              themeColor={c.value === null ? 'textSecondary' : chosen ? tone : 'text'}
              style={[styles.value, chosen ? styles.valueChosen : null]}>
              {c.text}
            </ThemedText>
            <View style={[styles.track, { backgroundColor: chosen ? theme.background : theme.backgroundSelected }]}>
              <View
                style={[
                  styles.bar,
                  { height, backgroundColor: theme[tone], opacity: chosen ? 1 : c.current ? 0.35 : 0.55 },
                  // Current period: a dashed outline as well as the lighter fill.
                  c.current && height > 0 ? [styles.current, { borderColor: theme[tone] }] : null,
                ]}
              />
            </View>
            <ThemedText type={chosen ? 'smallBold' : 'small'} themeColor={chosen ? 'text' : 'textSecondary'} style={styles.label} numberOfLines={1}>
              {top}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.soFar} numberOfLines={1}>
              {sub}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** "23 Nov" → day on the label line, month below (shown once per month); other labels as they are. */
function splitLabel(label: string): { top: string; month: string | null } {
  const m = /^(\d{1,2}) (\S+)$/.exec(label);
  return m ? { top: m[1], month: m[2] } : { top: label, month: null };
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
    gap: 4,
    paddingVertical: Spacing.two,
    borderRadius: 12,
  },
  value: {
    fontSize: 12,
    lineHeight: 16,
  },
  valueChosen: {
    fontWeight: '700',
  },
  track: {
    height: BAR_HEIGHT,
    width: '56%',
    maxWidth: 28,
    justifyContent: 'flex-end',
    borderRadius: 8,
    overflow: 'hidden',
  },
  bar: {
    width: '100%',
    borderRadius: 8,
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
