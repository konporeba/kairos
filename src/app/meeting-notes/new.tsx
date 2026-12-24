import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/action-button';
import { Choice } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { BackButton, ScreenTitle } from '@/components/screen-header';
import { Backdrop } from '@/components/backdrop';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { DEFAULT_NOTE_TITLE, MAX_NOTE_BYTES, noteBytes } from '@/lib/meeting-notes';
import { addDays } from '@/lib/postponements';
import { formatDay, localDay } from '@/lib/tasks';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/meeting-notes');
}

/** Days offered for when the meeting was: today and the six before it. */
const DAYS_BACK = 7;

/**
 * "From meeting notes" (S-12): paste notes from a meeting Wispr didn't record (or while it is
 * disconnected). Saved on the device at once, like any capture, and synced; the server then
 * reads the action items the same way as a Wispr meeting's.
 */
export default function PasteNotesScreen() {
  const theme = useTheme();
  const { pasteNote } = useTasks();
  const now = new Date();
  const today = localDay(now);
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(today);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const tooBig = noteBytes(text) + noteBytes(title) > MAX_NOTE_BYTES;

  async function save() {
    if (saving) return;
    if (!text.trim()) return setError('Paste or type the notes first.');
    if (tooBig) return setError('These notes are over 200 kB. Paste the part with the action items.');
    setSaving(true);
    try {
      const id = await pasteNote({ title, day, text });
      router.replace({ pathname: '/meeting-notes/[id]', params: { id } });
    } catch {
      setSaving(false);
      setError("Couldn't save on this device. Your notes are still here — try again.");
    }
  }

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea}>
        <BackButton label="Back" onPress={goBack} />
        <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <ScreenTitle kicker="Meeting notes" title="Paste notes, get tasks." marked="get tasks." />
            <ThemedText type="small" themeColor="textSecondary">
              Paste notes from a meeting: its action items become tasks, and what others owe you becomes waiting-for. Saved
              right away, even offline.
            </ThemedText>
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">Title</ThemedText>
            <ThemedTextInput value={title} onChangeText={setTitle} placeholder={DEFAULT_NOTE_TITLE} accessibilityLabel="Meeting title" maxLength={300} />
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">When</ThemedText>
            <View style={styles.choices} role="radiogroup" accessibilityLabel="Meeting day">
              {Array.from({ length: DAYS_BACK }, (_, i) => addDays(today, -i)).map((d) => (
                <Choice key={d} label={formatDay(d, null, now)} selected={day === d} onPress={() => setDay(d)} />
              ))}
            </View>
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">Notes</ThemedText>
            <ThemedTextInput
              value={text}
              onChangeText={(next) => {
                setText(next);
                setError(null);
              }}
              placeholder="Paste the notes — e.g. “Tom will check pricing by Friday”"
              accessibilityLabel="Meeting notes"
              multiline
              textAlignVertical="top"
              style={styles.text}
            />
            {tooBig ? (
              <ThemedText type="small" style={{ color: theme.warning }}>
                Over 200 kB: paste the part with the action items.
              </ThemedText>
            ) : null}
          </View>

          {error ? (
            <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
              {error}
            </ThemedText>
          ) : null}

          <ActionButton label={saving ? 'Saving…' : 'Save and read'} onPress={() => void save()} disabled={saving} />
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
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
  header: {
    gap: Spacing.half,
  },
  section: {
    gap: Spacing.two,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  text: {
    minHeight: 200,
  },
});
