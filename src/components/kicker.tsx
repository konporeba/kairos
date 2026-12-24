import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * The mono eyebrow above a heading: "—— TODAY · THU 24 DEC". A short rule, then uppercase
 * mono text in the accent colour (or `tone`).
 */
export function Kicker({
  children,
  tone = 'accent',
  rule = true,
  style,
}: {
  children: string;
  tone?: ThemeColor;
  rule?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.row, style]}>
      {rule ? <View style={[styles.rule, { backgroundColor: theme[tone] }]} /> : null}
      <ThemedText type="kicker" themeColor={tone} numberOfLines={1} style={styles.text}>
        {children}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  rule: {
    width: 18,
    height: 1.5,
    borderRadius: 1,
    opacity: 0.9,
  },
  text: {
    flexShrink: 1,
  },
});
