import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Card } from '@/components/card';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type NoticeTone = 'accent' | 'q2' | 'q3' | 'warning' | 'danger' | 'neutral';

/**
 * A note on Today and elsewhere: an icon in a tinted disc, a title, an optional line, and
 * actions (buttons) or body content below. Pressable as a whole with `onPress` (then a
 * chevron shows). Tones: accent (good news, AI), q2 (planning), warning (needs a look),
 * danger (failed), neutral.
 */
export function NoticeCard({
  icon,
  tone = 'neutral',
  title,
  body,
  right,
  children,
  onPress,
  accessibilityHint,
  role,
  style,
}: {
  icon: IconName;
  tone?: NoticeTone;
  title: ReactNode;
  body?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  onPress?: () => void;
  accessibilityHint?: string;
  role?: 'alert' | 'link' | 'button' | 'summary' | 'region';
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const colours: Record<NoticeTone, { fg: string; soft: string }> = {
    accent: { fg: theme.accent, soft: theme.accentSoft },
    q2: { fg: theme.q2, soft: theme.q2Soft },
    q3: { fg: theme.q3, soft: theme.q3Soft },
    warning: { fg: theme.warning, soft: theme.warningSoft },
    danger: { fg: theme.danger, soft: theme.dangerSoft },
    neutral: { fg: theme.textSecondary, soft: theme.backgroundSelected },
  };
  const { fg, soft } = colours[tone];
  return (
    <Card onPress={onPress} role={role ?? (onPress ? 'link' : undefined)} accessibilityHint={accessibilityHint} style={[styles.card, style]}>
      <View style={styles.head}>
        <View style={[styles.disc, { backgroundColor: soft }]}>
          <Icon name={icon} size={18} color={fg} />
        </View>
        <View style={styles.text}>
          {typeof title === 'string' ? <ThemedText type="smallBold">{title}</ThemedText> : title}
          {typeof body === 'string' ? (
            <ThemedText type="small" themeColor="textSecondary">
              {body}
            </ThemedText>
          ) : (
            body
          )}
        </View>
        {right}
        {onPress && !right ? <Icon name="chevronRight" size={18} color={theme.textTertiary} /> : null}
      </View>
      {children ? <View style={styles.children}>{children}</View> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.three - 4,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
  },
  disc: {
    width: 38,
    height: 38,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    gap: 2,
  },
  children: {
    gap: Spacing.two,
  },
});
