import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { openLink } from '@/components/task-research';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { splitLinks } from '@/lib/note-links';
import { NOTES_MAX } from '@/lib/tasks';

/** The counter shows from here on. */
const COUNT_FROM = NOTES_MAX - 2_000;

/**
 * Notes on the task screen (S-15): plain text, edited in a multi-line field and saved with the
 * form. When not being edited, links in the text open in the browser; tapping elsewhere edits.
 */
export function TaskNotes({ value, onChange, footer }: { value: string; onChange: (value: string) => void; footer?: React.ReactNode }) {
  const theme = useTheme();
  const [editing, setEditing] = useState(false);
  // Set when a change (usually a paste) went past the limit and its end was left out.
  const [cut, setCut] = useState(false);
  const parts = splitLinks(value);
  const hasLinks = parts.some((p) => p.url);

  return (
    <View style={styles.section} role="region" accessibilityLabel="Notes">
      <ThemedText type="smallBold">Notes</ThemedText>
      {editing || !hasLinks ? (
        <ThemedTextInput
          value={value}
          onChangeText={(text) => {
            // No maxLength: the browser would cut a paste silently, before this sees it.
            setCut(text.length > NOTES_MAX);
            onChange(text.slice(0, NOTES_MAX));
          }}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          autoFocus={editing && hasLinks}
          multiline
          placeholder="Anything worth keeping with the task — links open in the browser"
          accessibilityLabel="Notes"
          autoCapitalize="sentences"
          style={styles.input}
        />
      ) : (
        <Pressable
          role="button"
          accessibilityLabel="Edit notes"
          onPress={() => setEditing(true)}
          style={[styles.shown, { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected }]}>
          <ThemedText>
            {parts.map((part, i) =>
              part.url ? (
                <ThemedText
                  key={i}
                  role="link"
                  accessibilityHint="Opens in the browser"
                  style={{ color: theme.accent, textDecorationLine: 'underline' }}
                  onPress={() => void openLink(part.url as string)}>
                  {part.text}
                </ThemedText>
              ) : (
                part.text
              ),
            )}
          </ThemedText>
        </Pressable>
      )}
      {cut ? (
        <ThemedText type="small" themeColor="textSecondary" role="alert">
          Notes are at most {NOTES_MAX.toLocaleString('en')} characters: the end of the pasted text was left out.
        </ThemedText>
      ) : null}
      {value.length >= COUNT_FROM ? (
        <ThemedText type="small" themeColor="textSecondary" role="status">
          {value.length.toLocaleString('en')} of {NOTES_MAX.toLocaleString('en')} characters
        </ThemedText>
      ) : null}
      {footer}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  input: {
    minHeight: 88,
    textAlignVertical: 'top',
  },
  shown: {
    minHeight: 88,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
});
