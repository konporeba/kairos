import { Pressable, StyleSheet, type ViewStyle } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { webOnly } from '@/lib/web-style';

/**
 * A pill in a radio group (wrap several in a View with role="radiogroup"). The chosen one is
 * filled with ink and carries a check, so the choice reads at a glance in both schemes.
 */
export function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="radio"
      aria-checked={selected}
      onPress={onPress}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered;
        return [
          styles.choice,
          {
            backgroundColor: selected ? theme.ink : hovered ? theme.backgroundSelected : theme.backgroundElement,
            borderColor: selected ? theme.ink : theme.border,
            transform: [{ scale: state.pressed ? 0.97 : 1 }],
          },
          webOnly<ViewStyle>({ transition: 'background-color 140ms ease, border-color 140ms ease, transform 120ms ease', cursor: 'pointer' }),
        ];
      }}>
      {selected ? <Icon name="check" size={14} color={theme.onInk} strokeWidth={2.4} /> : null}
      <ThemedText type="smallBold" style={{ color: selected ? theme.onInk : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

export const choiceStyles = StyleSheet.create({
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
});

const styles = StyleSheet.create({
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 34,
    paddingHorizontal: Spacing.three - 2,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
});
