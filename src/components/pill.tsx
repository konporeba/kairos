import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { quadrantColours, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { QUADRANT_LABEL } from '@/lib/priority';

export type PillTone = 'neutral' | 'accent' | 'solid' | 'ink' | 'danger' | 'warning' | 'outline';

/**
 * A small label chip: mono caps by default ("4 SOURCES", "Q1", "NEW"), or sentence case
 * with `mono={false}`. Optional leading icon or colour dot. Pressable when given `onPress`.
 */
export function Pill({
  label,
  tone = 'neutral',
  icon,
  dot,
  mono = true,
  colours,
  onPress,
  accessibilityLabel,
  style,
}: {
  label: string;
  tone?: PillTone;
  icon?: IconName;
  dot?: string;
  mono?: boolean;
  /** Overrides the tone with exact colours. */
  colours?: { fg: string; bg: string; border?: string };
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const tones: Record<PillTone, { fg: string; bg: string; border?: string }> = {
    neutral: { fg: theme.textSecondary, bg: theme.backgroundSelected },
    accent: { fg: theme.accent, bg: theme.accentSoft },
    solid: { fg: theme.onAccent, bg: theme.accent },
    ink: { fg: theme.onInk, bg: theme.ink },
    danger: { fg: theme.danger, bg: theme.dangerSoft },
    warning: { fg: theme.warning, bg: theme.warningSoft },
    outline: { fg: theme.textSecondary, bg: 'transparent', border: theme.border },
  };
  const { fg, bg, border } = colours ?? tones[tone];
  const body = (
    <>
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      {icon ? <Icon name={icon} size={12} color={fg} strokeWidth={2.2} /> : null}
      <ThemedText type={mono ? 'kicker' : 'caption'} style={[mono ? styles.mono : styles.text, { color: fg }]} numberOfLines={1}>
        {label}
      </ThemedText>
    </>
  );
  const shape = [styles.pill, { backgroundColor: bg, borderColor: border ?? 'transparent' }, style];
  if (!onPress) {
    return (
      <View style={shape} accessibilityLabel={accessibilityLabel}>
        {body}
      </View>
    );
  }
  return (
    <Pressable role="button" accessibilityLabel={accessibilityLabel} onPress={onPress} hitSlop={6} style={shape}>
      {body}
    </Pressable>
  );
}

/** The Eisenhower badge: "Q1" in the quadrant's pastel. */
export function QuadrantBadge({ quadrant, long = false }: { quadrant: 1 | 2 | 3 | 4; long?: boolean }) {
  const theme = useTheme();
  const { fg, soft } = quadrantColours(theme, quadrant);
  return (
    <Pill
      label={long ? `Q${quadrant} · ${QUADRANT_SHORT[quadrant]}` : `Q${quadrant}`}
      colours={{ fg, bg: soft }}
      accessibilityLabel={QUADRANT_LABEL[quadrant]}
    />
  );
}

/** One-word names for the quadrants, used beside Q1–Q4. */
export const QUADRANT_SHORT: Record<1 | 2 | 3 | 4, string> = {
  1: 'Do first',
  2: 'Schedule',
  3: 'Quick win',
  4: 'Later',
};

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    paddingHorizontal: Spacing.two,
    height: 22,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  mono: {
    fontSize: 10.5,
    lineHeight: 14,
    letterSpacing: 0.9,
  },
  text: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: 500,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
});
