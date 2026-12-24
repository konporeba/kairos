import type { ReactNode } from 'react';
import { Pressable, type PressableProps, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

export type CardTone = 'plain' | 'muted' | 'accent' | 'danger' | 'warning' | 'q1' | 'q2' | 'q3' | 'q4';

/**
 * A surface: white card with a hairline and a soft shadow by day, a raised panel by night.
 * Tones tint it for notes and alerts (accent = AI and good news, warning = needs a look,
 * danger = something failed). `selected` rings it in the accent colour. With `onPress` it
 * is pressable and lifts slightly on hover.
 */
export function Card({
  children,
  tone = 'plain',
  selected = false,
  padded = true,
  style,
  onPress,
  ...pressable
}: {
  children: ReactNode;
  tone?: CardTone;
  selected?: boolean;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
} & Omit<PressableProps, 'style' | 'children' | 'onPress'>) {
  const theme = useTheme();
  const shadows = useShadows();
  const tint: Record<CardTone, { bg: string; border: string }> = {
    plain: { bg: theme.backgroundElement, border: theme.border },
    muted: { bg: theme.backgroundSelected, border: 'transparent' },
    accent: { bg: theme.accentSoft, border: 'transparent' },
    danger: { bg: theme.dangerSoft, border: 'transparent' },
    warning: { bg: theme.warningSoft, border: 'transparent' },
    q1: { bg: theme.q1Soft, border: 'transparent' },
    q2: { bg: theme.q2Soft, border: 'transparent' },
    q3: { bg: theme.q3Soft, border: 'transparent' },
    q4: { bg: theme.q4Soft, border: 'transparent' },
  };
  const { bg, border } = tint[tone];
  const base: StyleProp<ViewStyle> = [
    styles.card,
    padded && styles.padded,
    {
      backgroundColor: bg,
      borderColor: selected ? theme.accent : border,
      boxShadow: selected ? `${shadows.focus}, ${shadows.card}` : tone === 'plain' ? shadows.card : undefined,
    },
    style,
  ];
  if (!onPress) {
    return (
      <View style={base} role={pressable.role} accessibilityLabel={pressable.accessibilityLabel ?? undefined}>
        {children}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      {...pressable}
      style={(state) => {
        const { pressed, hovered } = state as { pressed: boolean; hovered?: boolean };
        return [
          base,
          styles.pressable,
          hovered && tone === 'plain' ? { boxShadow: shadows.raised, transform: [{ translateY: -1 }] } : null,
          pressed ? { transform: [{ scale: 0.985 }], opacity: 0.92 } : null,
        ];
      }}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: Radius.lg,
    borderWidth: 1,
    gap: Spacing.two,
  },
  padded: {
    padding: Spacing.three,
  },
  pressable: webOnly<ViewStyle>({
    transitionProperty: 'transform, box-shadow, opacity',
    transitionDuration: '160ms',
    cursor: 'pointer',
  }),
});
