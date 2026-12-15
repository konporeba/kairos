import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Swatch per tag colour name (mid tones that read on light and dark backgrounds). */
export const TAG_SWATCH: Record<string, string> = {
  red: '#e5484d',
  orange: '#f76b15',
  yellow: '#ffc53d',
  green: '#30a46c',
  teal: '#12a594',
  blue: '#0090ff',
  purple: '#8e4ec6',
  grey: '#8b8d98',
};

/** A tag: colour dot and name. With `onPress`, a toggle (selected = filled with the accent). */
export function TagChip({
  name,
  colour,
  selected,
  onPress,
}: {
  name: string;
  colour: string | null;
  selected?: boolean;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const body = (
    <>
      <View style={[styles.dot, { backgroundColor: (colour && TAG_SWATCH[colour]) || theme.textSecondary }]} />
      <ThemedText type="small" style={{ color: selected ? theme.onAccent : theme.textSecondary }}>
        {name}
      </ThemedText>
    </>
  );
  const style = [styles.chip, { backgroundColor: selected ? theme.accent : theme.backgroundElement }];
  if (!onPress) {
    return (
      <View style={style} accessibilityLabel={`Tag ${name}`}>
        {body}
      </View>
    );
  }
  return (
    <Pressable role="checkbox" aria-checked={!!selected} accessibilityLabel={`Tag ${name}`} onPress={onPress} style={style}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
    borderRadius: 999,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
