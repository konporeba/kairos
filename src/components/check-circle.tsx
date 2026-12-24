import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Icon } from '@/components/icon';
import { quadrantColours } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

/**
 * The round task checkbox. Open, its ring takes the task's quadrant colour (so priority reads
 * at a glance); done, it fills with the accent and the tick pops in, with a soft burst ring.
 */
export function CheckCircle({
  done,
  quadrant,
  onPress,
  accessibilityLabel,
  size = 24,
}: {
  done: boolean;
  quadrant: 1 | 2 | 3 | 4;
  onPress: () => void;
  accessibilityLabel: string;
  size?: number;
}) {
  const theme = useTheme();
  const { fg, soft } = quadrantColours(theme, quadrant);
  return (
    <Pressable
      role="checkbox"
      aria-checked={done}
      accessibilityLabel={accessibilityLabel}
      hitSlop={10}
      onPress={onPress}
      style={(state) => {
        const { hovered, pressed } = state as { pressed: boolean; hovered?: boolean };
        return [
          styles.box,
          { width: size, height: size, borderRadius: size / 2 },
          done
            ? { backgroundColor: theme.accent, borderColor: theme.accent }
            : { borderColor: fg, backgroundColor: hovered ? soft : 'transparent' },
          pressed ? styles.pressed : null,
        ];
      }}>
      {done ? (
        <>
          <View style={[styles.burst, { borderColor: theme.accent, borderRadius: size }]} />
          <View style={styles.pop}>
            <Icon name="check" size={size * 0.62} color={theme.onAccent} strokeWidth={3} />
          </View>
        </>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    ...webOnly<ViewStyle>({ transitionProperty: 'background-color, border-color, transform', transitionDuration: '160ms', cursor: 'pointer' }),
  },
  pressed: {
    transform: [{ scale: 0.88 }],
  },
  pop: webOnly<ViewStyle>({
    animationKeyframes: [{ '0%': { transform: 'scale(0.3)', opacity: 0 }, '60%': { transform: 'scale(1.18)', opacity: 1 }, '100%': { transform: 'scale(1)', opacity: 1 } }],
    animationDuration: '320ms',
    animationTimingFunction: 'cubic-bezier(0.2, 0.8, 0.3, 1.2)',
    animationFillMode: 'both',
  }),
  burst: {
    position: 'absolute',
    top: -2,
    left: -2,
    right: -2,
    bottom: -2,
    borderWidth: 2,
    opacity: 0,
    ...webOnly<ViewStyle>({
      animationKeyframes: [{ '0%': { transform: 'scale(1)', opacity: 0.7 }, '100%': { transform: 'scale(1.9)', opacity: 0 } }],
      animationDuration: '520ms',
      animationTimingFunction: 'ease-out',
      animationFillMode: 'both',
    }),
  },
});
