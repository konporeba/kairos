import { router } from 'expo-router';
import { type ComponentRef, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { CapturePreview } from '@/components/capture-preview';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useAiPreview } from '@/hooks/use-ai-preview';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { declinedFields, previewChips, previewRequest } from '@/lib/ai-preview';
import { type Ignore, parseCapture } from '@/lib/capture-parser';

// Keep the field focused after Enter, for rapid multi-capture. react-native-web reads
// blurOnSubmit; native reads submitBehavior.
const keepFocusOnSubmit = (Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' }) as object;

/**
 * One-line capture pinned to the bottom of the task screens. While typing, understood dates,
 * times, priority, `~list` and `#tag` show as chips; tapping a chip's × keeps those words as typed.
 * Enter stores the task on the device (in `listId`, or the Inbox, unless `~list` names
 * another; in `projectId`, if any), then clears the field and keeps focus. After a short pause, the AI's guess at the
 * list, tags and priority shows below as chips (S-04); removing one keeps the AI off that field.
 * Saving never waits for the AI. While the field is empty, "From meeting notes" offers pasting a
 * meeting's notes instead (S-12).
 */
export function CaptureBar({
  listId = null,
  tagIds = [],
  projectId = null,
}: {
  listId?: string | null;
  tagIds?: string[];
  projectId?: string | null;
}) {
  const theme = useTheme();
  const { capture, lists, tags, syncState } = useTasks();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState('');
  const [ignored, setIgnored] = useState<Ignore[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);

  const preview = useMemo(
    () => (text.trim() ? parseCapture(text, new Date(), ignored, lists, tags) : null),
    [text, ignored, lists, tags],
  );
  const tagKey = tagIds.join(',');
  const request = useMemo(
    () => previewRequest(preview, { listId, tagIds: tagKey ? tagKey.split(',') : [] }),
    [preview, listId, tagKey],
  );
  const ai = useAiPreview(request, syncState !== 'offline');
  const aiChips = previewChips(ai.preview, removed, request);

  async function submit() {
    if (!text.trim() || saving) {
      input.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const declined = declinedFields(ai.preview, removed, request);
      await capture(text, ignored, { listId, tagIds, projectId, declined }); // resolves once stored on the device
      setText('');
      setIgnored([]);
      setRemoved([]);
      ai.reset();
      setError(null);
    } catch {
      // Keep what was typed: nothing is lost when the device store refuses the write.
      setError("Couldn't save on this device. Your text is still here — try again.");
    } finally {
      setSaving(false);
      input.current?.focus();
    }
  }

  return (
    <View style={[styles.wrap, { borderTopColor: theme.backgroundSelected, backgroundColor: theme.background }]}>
      {preview && preview.tokens.length > 0 ? (
        <View style={styles.chips} accessibilityLabel="Understood">
          {preview.tokens.map((token) => (
            <View key={`${token.kind}-${token.start}`} style={[styles.chip, { backgroundColor: theme.backgroundSelected }]}>
              <ThemedText type="small">{token.label}</ThemedText>
              <Pressable
                role="button"
                accessibilityLabel={`Keep "${token.text}" as typed`}
                hitSlop={8}
                onPress={() => {
                  // A tag chip keeps just that word; the others keep their whole kind.
                  const ignore: Ignore = token.kind === 'tag' ? `tag:${token.text.slice(1)}` : token.kind;
                  setIgnored((current) => [...current, ignore]);
                  input.current?.focus();
                }}>
                <ThemedText type="smallBold" themeColor="textSecondary">
                  ×
                </ThemedText>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      <CapturePreview
        chips={aiChips}
        lists={lists}
        tags={tags}
        onRemove={(key) => {
          setRemoved((current) => [...current, key]);
          input.current?.focus();
        }}
      />
      {error ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
      <ThemedTextInput
        ref={input}
        value={text}
        onChangeText={(next) => {
          setText(next);
          if (!next.trim()) {
            setIgnored([]);
            setRemoved([]);
          }
        }}
        onSubmitEditing={submit}
        placeholder="Add a task — e.g. dentist tomorrow 3pm !!!"
        accessibilityLabel="Capture a task"
        returnKeyType="done"
        enterKeyHint="done"
        autoCapitalize="sentences"
        autoCorrect
        {...keepFocusOnSubmit}
      />
      {text === '' ? (
        <Pressable
          role="link"
          accessibilityHint="Paste a meeting's notes and get its action items as tasks"
          onPress={() => router.push('/meeting-notes/new')}
          style={styles.alt}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            From meeting notes
          </ThemedText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  alt: {
    alignSelf: 'flex-start',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two + Spacing.one,
    borderRadius: 999,
  },
});
