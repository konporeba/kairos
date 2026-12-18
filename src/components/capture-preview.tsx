import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PreviewChip } from '@/lib/ai-preview';

/**
 * The AI's live guess under the capture bar: one chip per list, tag or priority it would set.
 * Chips it is less sure of (it would only suggest them) are dimmed. Tapping a chip's × removes
 * it: saved with the task as the owner's choice, so the AI leaves that field alone.
 */
export function CapturePreview({
  chips,
  lists,
  tags,
  onRemove,
}: {
  chips: PreviewChip[];
  lists: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  onRemove: (key: string) => void;
}) {
  const theme = useTheme();
  if (chips.length === 0) return null;

  const label = (chip: PreviewChip) => {
    switch (chip.field) {
      case 'list_id':
        return `~${lists.find((l) => l.id === chip.id)?.name ?? 'list'}`;
      case 'tag_ids':
        return `#${tags.find((t) => t.id === chip.id)?.name ?? 'tag'}`;
      case 'important':
        return 'Important';
      case 'urgent':
        return 'Urgent';
    }
  };

  return (
    <View style={styles.chips} accessibilityLabel="AI suggestions for this task">
      <ThemedText type="small" themeColor="textSecondary">
        AI
      </ThemedText>
      {chips.map((chip) => (
        <View
          key={chip.key}
          style={[
            styles.chip,
            { borderColor: theme.accent, opacity: chip.kind === 'applied' ? 1 : 0.6 },
          ]}>
          <ThemedText
            type="small"
            accessibilityLabel={`${label(chip)}, ${chip.kind === 'applied' ? 'the AI will set it' : 'the AI will suggest it'}`}>
            {label(chip)}
          </ThemedText>
          <Pressable role="button" accessibilityLabel={`Don't let the AI set ${label(chip)}`} hitSlop={8} onPress={() => onRemove(chip.key)}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              ×
            </ThemedText>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two + Spacing.one,
    borderRadius: 999,
    borderWidth: 1,
  },
});
