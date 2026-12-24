import { Children, isValidElement, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

/**
 * A titled card of settings rows. Each row paints its own background; the group's border colour
 * shows through a 1 px gap between rows as the dividers, so a row that renders nothing leaves no line.
 */
export function SettingsGroup({ title, icon, children, footer }: { title: string; icon: IconName; children: ReactNode; footer?: string }) {
  const theme = useTheme();
  const shadows = useShadows();
  if (!Children.toArray(children).some(isValidElement)) return null;
  return (
    <View style={styles.wrap} role="region" accessibilityLabel={title}>
      <View style={styles.head}>
        <Icon name={icon} size={15} color={theme.textSecondary} />
        <ThemedText type="kicker" themeColor="textSecondary">
          {title}
        </ThemedText>
      </View>
      <View
        style={[
          styles.group,
          { backgroundColor: theme.border, borderColor: theme.border },
          webOnly<ViewStyle>({ boxShadow: shadows.card }),
        ]}>
        {children}
      </View>
      {footer ? (
        <ThemedText type="caption" themeColor="textTertiary" style={styles.footer}>
          {footer}
        </ThemedText>
      ) : null}
    </View>
  );
}

/** The chevron at the right of a settings row that opens its editor. */
export function RowChevron() {
  return (
    <View style={settingStyles.chevron} pointerEvents="none">
      <Icon name="chevronRight" size={16} color="textTertiary" />
    </View>
  );
}

export const settingStyles = StyleSheet.create({
  /** A summary row: room on the right for the chevron. */
  summary: {
    paddingRight: Spacing.six,
  },
  chevron: {
    position: 'absolute',
    right: Spacing.three,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
});

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.one,
  },
  group: {
    gap: 1,
    borderWidth: 1,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  footer: {
    paddingHorizontal: Spacing.one,
  },
});
