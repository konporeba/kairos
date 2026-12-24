import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

export type Segment<T extends string> = { value: T; label: string; icon?: IconName; accessibilityLabel?: string };

/** A segmented control (radio group): the chosen segment lifts onto a white pad. */
export function Segmented<T extends string>({
  segments,
  value,
  onChange,
  accessibilityLabel,
  size = 'md',
  fit = false,
  style,
}: {
  segments: Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
  size?: 'sm' | 'md';
  /** Segments as wide as their labels (in a row of other controls), not sharing the width equally. */
  fit?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const shadows = useShadows();
  return (
    <View role="radiogroup" accessibilityLabel={accessibilityLabel} style={[styles.track, { backgroundColor: theme.backgroundSelected }, style]}>
      {segments.map((s) => {
        const on = s.value === value;
        return (
          <Pressable
            key={s.value}
            role="radio"
            aria-checked={on}
            accessibilityLabel={s.accessibilityLabel}
            onPress={() => onChange(s.value)}
            style={[
              styles.segment,
              size === 'sm' ? styles.small : null,
              fit ? styles.fit : null,
              on ? { backgroundColor: theme.backgroundElement, boxShadow: shadows.card } : null,
            ]}>
            {s.icon ? <Icon name={s.icon} size={15} color={on ? theme.text : theme.textSecondary} /> : null}
            <ThemedText type="smallBold" style={[size === 'sm' ? styles.smallText : null, { color: on ? theme.text : theme.textSecondary }]} numberOfLines={1}>
              {s.label}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  fit: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
  },
  track: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: Radius.pill,
    gap: 2,
  },
  segment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: Spacing.two + Spacing.one,
    borderRadius: Radius.pill,
    ...webOnly<ViewStyle>({ transitionProperty: 'background-color, box-shadow', transitionDuration: '180ms', cursor: 'pointer' }),
  },
  small: {
    height: 28,
  },
  smallText: {
    fontSize: 13,
  },
});
