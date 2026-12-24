import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';

/** A titled card of related fields on a task: an icon, a title, an optional count and actions on the right. */
export function FieldGroup({
  title,
  icon,
  count,
  right,
  children,
  accessibilityLabel,
}: {
  title: string;
  icon: IconName;
  count?: string;
  right?: ReactNode;
  children: ReactNode;
  accessibilityLabel?: string;
}) {
  return (
    <Card style={styles.group} role="region" accessibilityLabel={accessibilityLabel ?? title}>
      <View style={styles.head}>
        <Icon name={icon} size={17} color="accent" />
        <ThemedText type="headline" role="heading" aria-level={2}>
          {title}
        </ThemedText>
        {count ? (
          <ThemedText type="mono" themeColor="textTertiary">
            {count}
          </ThemedText>
        ) : null}
        <View style={styles.flex} />
        {right}
      </View>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: Spacing.three - 4,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 28,
    paddingBottom: Spacing.one,
  },
  flex: {
    flex: 1,
  },
});
