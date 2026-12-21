import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useEstimates } from '@/hooks/use-estimates';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { differsFromEstimate, type Estimate } from '@/lib/estimates';
import type { PendingTask } from '@/lib/tasks';
import { shortMinutes } from '@/lib/time-entries';

/** "this series", "keyword 'plumber'", "list 'Work'". */
function basisText(estimate: Estimate, listName: (id: string) => string | undefined): string {
  if (estimate.basis.kind === 'series') return 'this series';
  if (estimate.basis.kind === 'keyword') return `keyword '${estimate.basis.label}'`;
  return `list '${listName(estimate.basis.label) ?? 'this list'}'`;
}

/**
 * The learned estimate on the task screen (S-19, FR-026): "Estimate ~45m (30–60m · from 7
 * similar · keyword 'plumber')". When the owner's own length differs a lot, a hint offers "Use
 * N", which sets the length as the owner's edit. The estimate itself is never written to the task.
 */
export function TaskEstimate({ task, onUse }: { task: PendingTask; onUse: (minutes: number) => void }) {
  const theme = useTheme();
  const { update, lists } = useTasks();
  const estimates = useEstimates();
  const [error, setError] = useState<string | null>(null);
  if (task.deletedAt || task.completedAt) return null;
  const estimate = estimates(task);
  if (!estimate) return null;

  const listName = (id: string) => lists.find((l) => l.id === id && !l.deletedAt)?.name;
  const range = estimate.low === estimate.high ? '' : `${shortMinutes(estimate.low)}–${shortMinutes(estimate.high)} · `;
  const hint = differsFromEstimate(task.durationMinutes, estimate);

  async function use() {
    setError(null);
    try {
      await update(task.id, { duration_minutes: estimate!.minutes });
      onUse(estimate!.minutes);
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  return (
    <View style={styles.section}>
      <ThemedText type="small" themeColor="textSecondary">
        Estimate ~{shortMinutes(estimate.minutes)} ({range}from {estimate.count} similar · {basisText(estimate, listName)})
      </ThemedText>
      {hint ? (
        <View style={styles.row}>
          <ThemedText type="small" style={styles.text}>
            Similar tasks took ~{shortMinutes(estimate.minutes)}
          </ThemedText>
          <Pressable
            role="button"
            hitSlop={8}
            accessibilityLabel={`Use ${estimate.minutes} minutes as this task's length`}
            onPress={() => void use()}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Use {estimate.minutes}
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  text: {
    flex: 1,
  },
});
