import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { displayName, iconFor } from '@/lib/list-icons';

/** Swatch per tag colour name: pastel mid tones that read on Day and Night backgrounds. */
export const TAG_SWATCH: Record<string, string> = {
  red: '#F06A82',
  orange: '#F59A5B',
  yellow: '#E8B931',
  green: '#3FBF85',
  teal: '#2BB8A6',
  blue: '#5B9BF0',
  purple: '#9B7CF0',
  grey: '#98A0B3',
};

/** A tag: its interface icon and name (without emoji). With `onPress`, a toggle (selected = mint with a tick). */
export function TagChip({
  name,
  colour,
  icon,
  selected,
  onPress,
}: {
  name: string;
  colour: string | null;
  icon?: string | null;
  selected?: boolean;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const shown = displayName(name);
  const body = (
    <>
      {selected ? (
        <Icon name="check" size={12} color={theme.accent} strokeWidth={3} />
      ) : (
        <Icon name={iconFor({ name, icon }, 'tag')} size={12} color={(colour && TAG_SWATCH[colour]) || theme.textTertiary} strokeWidth={2.2} />
      )}
      <ThemedText type="caption" style={{ color: selected ? theme.accent : theme.textSecondary }}>
        {shown}
      </ThemedText>
    </>
  );
  const style = [
    styles.chip,
    { backgroundColor: selected ? theme.accentSoft : theme.backgroundSelected, borderColor: selected ? theme.accent : 'transparent' },
  ];
  if (!onPress) {
    return (
      <View style={style} accessibilityLabel={`Tag ${shown}`}>
        {body}
      </View>
    );
  }
  return (
    <Pressable role="checkbox" aria-checked={!!selected} accessibilityLabel={`Tag ${shown}`} onPress={onPress} style={style}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
});
