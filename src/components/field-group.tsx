import { createContext, type ReactNode, useContext } from 'react';
import { StyleSheet, View } from 'react-native';

import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/**
 * True inside the task screen: groups render flat (a small heading over a hairline, no card),
 * like TickTick's task page, so notes, checklist and subtasks read as one page.
 */
export const FlatFieldGroups = createContext(false);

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
  const flat = useContext(FlatFieldGroups);
  const theme = useTheme();
  const head = (
    <View style={[styles.head, flat && styles.flatHead]}>
      <Icon name={icon} size={flat ? 15 : 17} color={flat ? 'textTertiary' : 'accent'} />
      <ThemedText type={flat ? 'smallBold' : 'headline'} themeColor={flat ? 'textSecondary' : undefined} role="heading" aria-level={2}>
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
  );
  if (flat) {
    return (
      <View style={[styles.flat, { borderTopColor: theme.border }]} role="region" accessibilityLabel={accessibilityLabel ?? title}>
        {head}
        {children}
      </View>
    );
  }
  return (
    <Card style={styles.group} role="region" accessibilityLabel={accessibilityLabel ?? title}>
      {head}
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: Spacing.three - 4,
  },
  flat: {
    gap: Spacing.two,
    paddingTop: Spacing.three - 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 28,
    paddingBottom: Spacing.one,
  },
  flatHead: {
    minHeight: 22,
    paddingBottom: 0,
  },
  flex: {
    flex: 1,
  },
});
