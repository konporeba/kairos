import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
};

/** Full-width button used by the sign-in, enrolment and lock screens. */
export function ActionButton({ label, onPress, variant = 'primary', disabled = false }: Props) {
  const theme = useTheme();
  const primary = variant === 'primary';
  return (
    <Pressable
      role="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        { backgroundColor: primary ? theme.accent : theme.backgroundElement, opacity: disabled ? 0.5 : 1 },
      ]}>
      <ThemedText type="smallBold" style={primary ? styles.primaryText : { color: theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderRadius: Spacing.two,
  },
  primaryText: {
    color: '#FFFFFF',
  },
});
