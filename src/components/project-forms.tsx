import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { type DateDraft, DateFields, resolveDate } from '@/components/date-fields';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { type Goal, goalChoices, goalOf, type Project } from '@/lib/projects';

type Form = { kind: 'project'; row: Project | null } | { kind: 'goal'; row: Goal | null };

/**
 * Creates or edits a project (name, deadline, goal) or a goal (name, target date). An edit sends
 * only the fields changed here, so one synced in meanwhile is kept. `onDelete` adds a Delete button.
 */
export function ProjectForm({ kind, row, onDone, onDelete }: Form & { onDone: () => void; onDelete?: () => Promise<void> }) {
  const theme = useTheme();
  const now = useNow();
  const { goals, createProject, updateProject, createGoal, updateGoal } = useTasks();
  const [initial] = useState(() => ({
    name: row?.name ?? '',
    date: (kind === 'project' ? row?.deadlineOn : row?.targetOn) ?? null,
    goalId: kind === 'project' && row ? (goalOf(row, goals)?.id ?? null) : null,
  }));
  const [name, setName] = useState(initial.name);
  const [day, setDay] = useState<DateDraft>({ date: initial.date, phrase: '', time: '' });
  const [goalId, setGoalId] = useState<string | null>(initial.goalId);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dayLabel = kind === 'project' ? 'Deadline' : 'Target date';
  const choices = goalChoices(goals, initial.goalId);

  async function save() {
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) return setError(`A ${kind} needs a name.`);
    const { date, phraseInvalid } = resolveDate(day, now);
    if (phraseInvalid) return setError(`Couldn't understand the ${dayLabel.toLowerCase()}.`);
    const named = trimmed !== initial.name ? { name: trimmed } : {};
    const moved = date !== initial.date;
    setSaving(true);
    try {
      if (kind === 'project') {
        const fields = {
          ...named,
          ...(moved ? { deadline_on: date } : {}),
          ...(goalId !== initial.goalId ? { goal_id: goalId } : {}),
        };
        if (!row) await createProject({ name: trimmed, goalId, deadlineOn: date });
        else if (Object.keys(fields).length > 0) await updateProject(row.id, fields);
      } else {
        const fields = { ...named, ...(moved ? { target_on: date } : {}) };
        if (!row) await createGoal({ name: trimmed, targetOn: date });
        else if (Object.keys(fields).length > 0) await updateGoal(row.id, fields);
      }
      onDone();
    } catch {
      setError("Couldn't save on this device. Try again.");
      setSaving(false);
    }
  }

  async function remove() {
    try {
      await onDelete?.();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  return (
    <Card style={styles.form}>
      {row ? null : <ThemedText type="smallBold">New {kind}</ThemedText>}
      <ThemedTextInput
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void save()}
        placeholder={kind === 'project' ? 'Project name — e.g. Office move' : 'Goal name — e.g. New office'}
        accessibilityLabel={kind === 'project' ? 'Project name' : 'Goal name'}
        autoFocus={!row}
      />
      <DateFields label={dayLabel} draft={day} onChange={setDay} now={now} withTime={false} />
      {kind === 'project' && choices.length > 0 ? (
        <>
          <ThemedText type="smallBold">Goal</ThemedText>
          <View style={choiceStyles.choices} role="radiogroup" accessibilityLabel="Goal">
            <Choice label="No goal" selected={!choices.some((g) => g.id === goalId)} onPress={() => setGoalId(null)} />
            {choices.map((g) => (
              <Choice
                key={g.id}
                label={g.completedAt ? `${g.name} (completed)` : g.name}
                selected={goalId === g.id}
                onPress={() => setGoalId(g.id)}
              />
            ))}
          </View>
        </>
      ) : null}
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      <View style={choiceStyles.choices}>
        <Button label={row ? 'Save' : 'Create'} icon="check" size="sm" variant="primary" onPress={() => void save()} />
        <Button label="Cancel" size="sm" variant="ghost" onPress={onDone} />
        {onDelete ? <Button label={`Delete ${kind}`} icon="trash" size="sm" variant="danger" onPress={() => void remove()} /> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: Spacing.two,
  },
});
