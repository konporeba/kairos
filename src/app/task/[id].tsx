import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/action-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showUndo } from '@/components/undo-toast';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { parseCapture, type Priority } from '@/lib/capture-parser';
import { formatDue, type PendingTask, type TaskFields } from '@/lib/tasks';

const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 0, label: 'None' },
  { value: 1, label: 'Low' },
  { value: 2, label: 'Medium' },
  { value: 3, label: 'High' },
];

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.choice, { backgroundColor: selected ? theme.accent : theme.backgroundElement }]}>
      <ThemedText type="small" style={{ color: selected ? theme.onAccent : theme.text }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

export default function TaskScreen() {
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tasks, loaded } = useTasks();
  const task = tasks.find((t) => t.id === id && !t.deletedAt);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <Pressable role="link" onPress={goBack}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ‹ Back
          </ThemedText>
        </Pressable>
        {!loaded ? null : task ? (
          <TaskEditor key={task.id} task={task} />
        ) : (
          <ThemedView style={styles.section}>
            <ThemedText type="subtitle">Task not found</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              It may have been deleted on another device.
            </ThemedText>
          </ThemedView>
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

function TaskEditor({ task }: { task: PendingTask }) {
  const theme = useTheme();
  const { update, remove, restore } = useTasks();
  const now = new Date();
  const quick = {
    Today: parseCapture('today', now).dueDate,
    Tomorrow: parseCapture('tomorrow', now).dueDate,
    'Next week': parseCapture('next week', now).dueDate,
  };

  const [title, setTitle] = useState(task.title);
  const [dueDate, setDueDate] = useState<string | null>(task.dueDate);
  const [datePhrase, setDatePhrase] = useState('');
  const [timeText, setTimeText] = useState(task.dueTime ?? '');
  const [priority, setPriority] = useState<Priority>(task.priority);
  const [error, setError] = useState<string | null>(null);

  const phrase = datePhrase.trim() ? parseCapture(datePhrase, now, ['time', 'priority']) : null;
  const phraseDate = phrase?.dueDate ?? null;
  const parsedTime = timeText.trim() ? parseCapture(timeText, now, ['date', 'priority']).dueTime : null;
  const timeInvalid = timeText.trim() !== '' && parsedTime === null;
  const effectiveDate = phraseDate ?? dueDate;
  const preview = formatDue({ ...task, dueDate: effectiveDate, dueTime: effectiveDate ? parsedTime : null, completedAt: null }, now);

  async function save() {
    const nextTitle = title.trim();
    if (!nextTitle) return setError('A task needs a title.');
    if (datePhrase.trim() && !phraseDate) return setError(`Couldn't understand the date "${datePhrase.trim()}".`);
    if (timeInvalid) return setError(`Couldn't understand the time "${timeText.trim()}".`);
    const nextTime = effectiveDate ? parsedTime : null;

    const fields: TaskFields = {};
    if (nextTitle !== task.title) fields.title = nextTitle;
    if (effectiveDate !== task.dueDate) fields.due_date = effectiveDate;
    if (nextTime !== task.dueTime) fields.due_time = nextTime;
    if (priority !== task.priority) fields.priority = priority;

    try {
      if (Object.keys(fields).length > 0) await update(task.id, fields);
      goBack();
    } catch {
      setError("Couldn't save on this device. Try again.");
    }
  }

  async function handleDelete() {
    try {
      await remove(task.id);
      showUndo(`Deleted "${task.title}"`, () => void restore(task.id));
      goBack();
    } catch {
      setError("Couldn't delete on this device. Try again.");
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      <View style={styles.section}>
        <ThemedText type="smallBold">Title</ThemedText>
        <ThemedTextInput value={title} onChangeText={setTitle} accessibilityLabel="Title" autoCapitalize="sentences" />
        {task.rawInput !== task.title ? (
          <ThemedText type="small" themeColor="textSecondary">
            Captured as “{task.rawInput}”
          </ThemedText>
        ) : null}
      </View>

      <View style={styles.section}>
        <ThemedText type="smallBold">Date</ThemedText>
        <View style={styles.choices} accessibilityRole="radiogroup">
          {(Object.keys(quick) as (keyof typeof quick)[]).map((label) => (
            <Choice
              key={label}
              label={label}
              selected={!phraseDate && dueDate === quick[label]}
              onPress={() => {
                setDueDate(quick[label]);
                setDatePhrase('');
              }}
            />
          ))}
          <Choice
            label="None"
            selected={!phraseDate && dueDate === null}
            onPress={() => {
              setDueDate(null);
              setDatePhrase('');
            }}
          />
        </View>
        <ThemedTextInput
          value={datePhrase}
          onChangeText={setDatePhrase}
          placeholder="Or type a date — e.g. fri, 20 dec, in 3 days"
          accessibilityLabel="Date as words"
        />
      </View>

      <View style={styles.section}>
        <ThemedText type="smallBold">Time (optional)</ThemedText>
        <ThemedTextInput
          value={timeText}
          onChangeText={setTimeText}
          placeholder="e.g. 15:00 or 3pm"
          accessibilityLabel="Time"
          autoCapitalize="none"
        />
        {timeInvalid ? (
          <ThemedText type="small" style={{ color: theme.accent }}>
            Not a time Kairos understands
          </ThemedText>
        ) : parsedTime && !effectiveDate ? (
          <ThemedText type="small" themeColor="textSecondary">
            A time needs a date; pick one above.
          </ThemedText>
        ) : null}
        <ThemedText type="small" themeColor="textSecondary">
          Due: {preview ? preview.label : 'no date'}
        </ThemedText>
      </View>

      <View style={styles.section}>
        <ThemedText type="smallBold">Priority</ThemedText>
        <View style={styles.choices} accessibilityRole="radiogroup">
          {PRIORITIES.map((p) => (
            <Choice key={p.value} label={p.label} selected={priority === p.value} onPress={() => setPriority(p.value)} />
          ))}
        </View>
      </View>

      {error ? (
        <ThemedText type="small" accessibilityRole="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}

      <ActionButton label="Save" onPress={() => void save()} />
      <ActionButton label="Delete task" variant="secondary" onPress={() => void handleDelete()} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.four,
    gap: Spacing.three,
  },
  form: {
    gap: Spacing.four,
    paddingBottom: Spacing.five,
  },
  section: {
    gap: Spacing.two,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  choice: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: 999,
  },
});
