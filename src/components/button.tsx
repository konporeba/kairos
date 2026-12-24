import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

export type ButtonVariant = 'primary' | 'accent' | 'soft' | 'secondary' | 'ghost' | 'danger' | 'dangerSolid';
export type ButtonSize = 'sm' | 'md' | 'lg';

type Common = {
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  role?: 'button' | 'link' | 'tab' | 'menuitem';
  style?: StyleProp<ViewStyle>;
};

function useVariant(variant: ButtonVariant) {
  const theme = useTheme();
  switch (variant) {
    case 'primary':
      return { bg: theme.ink, fg: theme.onInk, border: theme.ink };
    case 'accent':
      return { bg: theme.accent, fg: theme.onAccent, border: theme.accent };
    case 'soft':
      return { bg: theme.accentSoft, fg: theme.accent, border: 'transparent' };
    case 'secondary':
      return { bg: theme.backgroundElement, fg: theme.text, border: theme.border };
    case 'danger':
      return { bg: theme.dangerSoft, fg: theme.danger, border: 'transparent' };
    case 'dangerSolid':
      return { bg: theme.danger, fg: theme.onInk, border: theme.danger };
    default:
      return { bg: 'transparent', fg: theme.accent, border: 'transparent' };
  }
}

/** A pill button with an optional icon. `primary` is ink (one per view); `ghost` replaces text links. */
export function Button({
  label,
  icon,
  iconRight,
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  onPress,
  disabled = false,
  busy = false,
  accessibilityLabel,
  accessibilityHint,
  role = 'button',
  style,
}: Common & {
  label: string;
  icon?: IconName;
  iconRight?: IconName;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}) {
  const theme = useTheme();
  const paint = useVariant(variant);
  const dims = SIZES[size];
  const inactive = disabled || busy;
  // A filled button that can't be pressed yet goes quiet (a soft fill), not a faded slab.
  const off = disabled && !busy && (variant === 'primary' || variant === 'accent' || variant === 'dangerSolid');
  const bg = off ? theme.backgroundSelected : paint.bg;
  const fg = off ? theme.textSecondary : paint.fg;
  const border = off ? 'transparent' : paint.border;
  return (
    <Pressable
      role={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={(state) => {
        const { pressed, hovered } = state as { pressed: boolean; hovered?: boolean };
        return [
          styles.button,
          {
            height: dims.height,
            paddingHorizontal: variant === 'ghost' ? dims.ghostPad : dims.pad,
            backgroundColor: bg,
            borderColor: border,
            opacity: off ? 1 : inactive ? 0.5 : 1,
          },
          fullWidth ? styles.full : styles.hug,
          hovered && !inactive ? styles.hover : null,
          pressed && !inactive ? styles.pressed : null,
          style,
        ];
      }}>
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={dims.icon} color={fg} /> : null}
      <ThemedText style={[dims.text, { color: fg }]} numberOfLines={1}>
        {label}
      </ThemedText>
      {iconRight ? <Icon name={iconRight} size={dims.icon} color={fg} /> : null}
    </Pressable>
  );
}

export type IconButtonVariant = 'plain' | 'soft' | 'outline' | 'primary' | 'accent';

/** A round icon-only button; always give it an accessibility label. */
export function IconButton({
  icon,
  accessibilityLabel,
  variant = 'plain',
  size = 'md',
  colour,
  onPress,
  disabled = false,
  accessibilityHint,
  role = 'button',
  style,
  badge,
}: Omit<Common, 'accessibilityLabel'> & {
  icon: IconName;
  accessibilityLabel: string;
  variant?: IconButtonVariant;
  size?: ButtonSize;
  colour?: string;
  /** A small dot or count on the corner. */
  badge?: ReactNode;
}) {
  const theme = useTheme();
  const box = size === 'sm' ? 30 : size === 'lg' ? 46 : 38;
  const palette: Record<IconButtonVariant, { bg: string; fg: string; border: string }> = {
    plain: { bg: 'transparent', fg: theme.textSecondary, border: 'transparent' },
    soft: { bg: theme.backgroundSelected, fg: theme.text, border: 'transparent' },
    outline: { bg: theme.backgroundElement, fg: theme.text, border: theme.border },
    primary: { bg: theme.ink, fg: theme.onInk, border: theme.ink },
    accent: { bg: theme.accent, fg: theme.onAccent, border: theme.accent },
  };
  const { bg, fg, border } = palette[variant];
  return (
    <Pressable
      role={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      style={(state) => {
        const { pressed, hovered } = state as { pressed: boolean; hovered?: boolean };
        return [
          styles.iconButton,
          { width: box, height: box, backgroundColor: bg, borderColor: border, opacity: disabled ? 0.45 : 1 },
          hovered && !disabled && variant === 'plain' ? { backgroundColor: theme.backgroundSelected } : null,
          hovered && !disabled && variant !== 'plain' ? styles.hover : null,
          pressed && !disabled ? styles.pressed : null,
          style,
        ];
      }}>
      <Icon name={icon} size={size === 'sm' ? 16 : size === 'lg' ? 22 : 19} color={colour ?? fg} />
      {badge ? <View style={styles.badge}>{badge}</View> : null}
    </Pressable>
  );
}

const SIZES = {
  sm: { height: 32, pad: 12, ghostPad: 6, icon: 15, text: { fontSize: 13, lineHeight: 18, fontWeight: 600 as const } },
  md: { height: 40, pad: 16, ghostPad: 8, icon: 17, text: { fontSize: 15, lineHeight: 20, fontWeight: 600 as const } },
  lg: { height: 52, pad: 22, ghostPad: 10, icon: 19, text: { fontSize: 16, lineHeight: 22, fontWeight: 600 as const } },
};

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderRadius: Radius.pill,
    borderWidth: 1,
    ...webOnly<ViewStyle>({ transitionProperty: 'transform, opacity, filter', transitionDuration: '140ms', cursor: 'pointer', userSelect: 'none' }),
  },
  hug: {
    alignSelf: 'flex-start',
  },
  full: {
    alignSelf: 'stretch',
  },
  hover: webOnly<ViewStyle>({ filter: 'brightness(1.04)', transform: [{ translateY: -1 }] }),
  pressed: {
    transform: [{ scale: 0.97 }],
    opacity: 0.88,
  },
  iconButton: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    borderWidth: 1,
    ...webOnly<ViewStyle>({ transitionProperty: 'transform, background-color', transitionDuration: '140ms', cursor: 'pointer' }),
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
  },
});
