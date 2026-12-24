import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** A section title in a list: icon, title, optional count, optional action on the right. */
export function SectionHeader({
  title,
  icon,
  count,
  hint,
  tone = 'text',
  right,
  style,
}: {
  title: string;
  icon?: IconName;
  count?: number | string;
  hint?: string;
  tone?: ThemeColor;
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.row}>
        <View style={styles.left}>
          {icon ? <Icon name={icon} size={16} color={tone === 'text' ? 'textSecondary' : tone} /> : null}
          <ThemedText type="smallBold" themeColor={tone} role="heading" aria-level={2}>
            {title}
          </ThemedText>
          {count !== undefined ? (
            <ThemedText type="mono" themeColor="textSecondary">
              {count}
            </ThemedText>
          ) : null}
        </View>
        {right}
      </View>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
    </View>
  );
}

/** Centered note for an empty view: icon in a soft disc, a line, and an optional hint/action. */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: IconName;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.disc, { backgroundColor: theme.accentSoft }]}>
        <Icon name={icon} size={26} color="accent" />
      </View>
      <ThemedText type="headline" style={styles.centre}>
        {title}
      </ThemedText>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.centre}>
          {hint}
        </ThemedText>
      ) : null}
      {action}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    minHeight: 28,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 1,
  },
  empty: {
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.five,
    paddingHorizontal: Spacing.four,
  },
  disc: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.one,
    overflow: 'hidden',
  },
  centre: {
    textAlign: 'center',
  },
});
