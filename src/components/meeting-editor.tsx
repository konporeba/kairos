import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import type { Meeting } from '@/lib/meetings';
import { hhmm, minutesOf } from '@/lib/settings';

/** Why a meeting can't be saved, or null. */
export function meetingProblem(startsAt: string, endsAt: string): string | null {
  const s = hhmm(startsAt);
  const e = hhmm(endsAt);
  if (!s || !e) return 'Use times like 09:30.';
  if (minutesOf(s) >= minutesOf(e)) return 'A meeting must start before it ends.';
  return null;
}

/**
 * Adds a meeting to a day, or edits / removes one. Meetings are busy time for the day plan; a
 * meeting read from a screenshot can be fixed here like any other.
 */
export function MeetingEditor({
  planDate,
  meeting,
  onDone,
}: {
  planDate: string;
  meeting?: Meeting;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { addMeeting, updateMeeting, removeMeeting } = useTasks();
  const [title, setTitle] = useState(meeting?.title ?? '');
  const [startsAt, setStartsAt] = useState(meeting?.startsAt ?? '');
  const [endsAt, setEndsAt] = useState(meeting?.endsAt ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    const found = meetingProblem(startsAt, endsAt);
    if (found) {
      setProblem(found);
      return;
    }
    const s = hhmm(startsAt) as string;
    const e = hhmm(endsAt) as string;
    const t = title.trim();
    if (meeting) {
      const fields: Record<string, string> = {};
      if (s !== meeting.startsAt) fields.starts_at = s;
      if (e !== meeting.endsAt) fields.ends_at = e;
      if (t !== meeting.title) fields.title = t;
      // A screenshot meeting the owner corrects becomes theirs, so the next reading keeps it.
      if (Object.keys(fields).length > 0 && meeting.source === 'screenshot') fields.source = 'owner';
      if (Object.keys(fields).length > 0) await updateMeeting(meeting.id, fields);
    } else {
      await addMeeting({ planDate, startsAt: s, endsAt: e, title: t });
    }
    onDone();
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">{meeting ? 'Edit meeting' : 'Add meeting'}</ThemedText>
      <ThemedTextInput
        accessibilityLabel="Meeting title"
        placeholder="Title (optional)"
        value={title}
        onChangeText={setTitle}
      />
      <View style={styles.row}>
        <ThemedTextInput
          accessibilityLabel="Starts"
          placeholder="Starts 09:00"
          inputMode="numeric"
          maxLength={5}
          value={startsAt}
          onChangeText={setStartsAt}
          style={styles.time}
        />
        <ThemedTextInput
          accessibilityLabel="Ends"
          placeholder="Ends 10:00"
          inputMode="numeric"
          maxLength={5}
          value={endsAt}
          onChangeText={setEndsAt}
          onSubmitEditing={save}
          style={styles.time}
        />
      </View>
      {problem ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {problem}
        </ThemedText>
      ) : null}
      <View style={styles.actions}>
        <Pressable role="button" onPress={save}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Save
          </ThemedText>
        </Pressable>
        {meeting ? (
          <Pressable
            role="button"
            onPress={async () => {
              await removeMeeting(meeting.id);
              onDone();
            }}>
            <ThemedText type="small" themeColor="textSecondary">
              Remove
            </ThemedText>
          </Pressable>
        ) : null}
        <Pressable role="button" onPress={onDone}>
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
    gap: Spacing.two,
  },
  time: {
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.four,
  },
});
