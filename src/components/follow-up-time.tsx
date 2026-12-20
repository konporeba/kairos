import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { TimeInput } from '@/components/time-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { typedTime } from '@/lib/settings';

/**
 * When follow-up nudges arrive (S-11), in the owner's time zone; synced to every device. The
 * nudge for a waiting task comes on its follow-up day at this time.
 */
export function FollowUpTime() {
  const theme = useTheme();
  const { settings, setHours } = useTasks();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (draft === null) {
    return (
      <Pressable
        role="button"
        accessibilityLabel={`Follow-up nudges at ${settings.followUpTime}. Edit`}
        onPress={() => {
          setProblem(null);
          setDraft(settings.followUpTime);
        }}
        style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="smallBold">Follow-up nudges</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          On the follow-up day at {settings.followUpTime}
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.accent }}>
          Edit
        </ThemedText>
      </Pressable>
    );
  }

  async function save() {
    const time = typedTime(draft);
    if (!time) return setProblem('Type a time, e.g. 09:00.');
    if (time !== settings.followUpTime) await setHours({ follow_up_time: time });
    setDraft(null);
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Follow-up nudges</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        When a waiting task&apos;s follow-up day comes, you get a nudge at this time.
      </ThemedText>
      <TimeInput value={draft} onChangeText={setDraft} accessibilityLabel="Follow-up nudges at" placeholder="09:00" />
      {problem ? (
        <ThemedText type="small" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.row}>
        <Pressable role="button" onPress={() => void save()}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Save
          </ThemedText>
        </Pressable>
        <Pressable role="button" onPress={() => setDraft(null)}>
          <ThemedText type="small" themeColor="textSecondary">
            Cancel
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
