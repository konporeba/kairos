import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PreviewChip } from '@/lib/ai-preview';

/**
 * The AI's live guess under the capture bar: one chip per list, tag or priority it would set.
 * Chips it is less sure of (it would only suggest them) are dashed. Tapping a chip's × removes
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
      <View style={styles.ai}>
        <Icon name="sparkles" size={13} color={theme.accent} />
        <ThemedText type="kicker">AI</ThemedText>
      </View>
      {chips.map((chip) => (
        <View
          key={chip.key}
          style={[
            styles.chip,
            chip.kind === 'applied'
              ? { backgroundColor: theme.q2Soft, borderColor: 'transparent' }
              : { borderColor: theme.q2, borderStyle: 'dashed' },
          ]}>
          <ThemedText
            type="caption"
            style={{ color: theme.q2 }}
            accessibilityLabel={`${label(chip)}, ${chip.kind === 'applied' ? 'the AI will set it' : 'the AI will suggest it'}`}>
            {label(chip)}
          </ThemedText>
          <Pressable role="button" accessibilityLabel={`Don't let the AI set ${label(chip)}`} hitSlop={8} onPress={() => onRemove(chip.key)}>
            <Icon name="x" size={13} color={theme.q2} />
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
  ai: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 3,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
});
