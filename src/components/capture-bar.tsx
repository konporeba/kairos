import { router, useFocusEffect } from 'expo-router';
import { type ComponentRef, useCallback, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, type ViewStyle } from 'react-native';

import { IconButton } from '@/components/button';
import { CapturePreview } from '@/components/capture-preview';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Radius, Spacing } from '@/constants/theme';
import { useAiPreview } from '@/hooks/use-ai-preview';
import { usePhotoCapture } from '@/hooks/use-attachments';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { declinedFields, previewChips, previewRequest } from '@/lib/ai-preview';
import type { PickedAsset } from '@/lib/attachment-prepare';
import { type Ignore, parseCapture, type TokenKind } from '@/lib/capture-parser';
import { subscribeCapture } from '@/lib/command-bus';
import { CameraDeniedError, pickPhoto, takePhoto } from '@/lib/pick-photo';
import { webOnly } from '@/lib/web-style';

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
 * meeting's notes instead (S-12). "Add photo" (S-14) captures a photo with what was typed as its
 * note: the task is saved at once with the photo attached, and the AI reads the photo later.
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
  const shadows = useShadows();
  const [focused, setFocused] = useState(false);
  const { capture, lists, tags, syncState } = useTasks();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState('');
  const [ignored, setIgnored] = useState<Ignore[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const capturePhoto = usePhotoCapture();
  const [notice, setNotice] = useState<string | null>(null);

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

  // The "n" shortcut and the command palette's "Add as a task" reach the capture bar in front.
  useFocusEffect(
    useCallback(
      () =>
        subscribeCapture((next) => {
          if (next !== null) setText(next);
          setTimeout(() => input.current?.focus(), 30);
        }),
      [],
    ),
  );

  async function submit() {
    if (!text.trim() || saving) {
      input.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const declined = declinedFields(ai.preview, removed, request);
      await capture(text, ignored, { listId, tagIds, projectId, declined }); // resolves once stored on the device
      clear();
      setNotice(null);
    } catch {
      // Keep what was typed: nothing is lost when the device store refuses the write.
      setError("Couldn't save on this device. Your text is still here — try again.");
    } finally {
      setSaving(false);
      input.current?.focus();
    }
  }

  function clear() {
    setText('');
    setIgnored([]);
    setRemoved([]);
    ai.reset();
    setError(null);
  }

  async function addPhoto(pick: () => Promise<PickedAsset | null>) {
    if (saving) return;
    setError(null);
    setNotice(null);
    let asset: PickedAsset | null;
    try {
      asset = await pick();
    } catch (e) {
      return setError(e instanceof CameraDeniedError ? e.message : "Couldn't open the photos. Try again.");
    }
    if (!asset) return;
    setSaving(true);
    try {
      // The note is kept as typed (no chips): the photo's reading fills in the rest.
      const result = await capturePhoto(asset, text, { listId, tagIds, projectId });
      if (!result.ok) return setError(result.message); // nothing saved: the text stays
      clear();
      setNotice(result.attachMessage ? `Task saved, but the photo wasn't attached: ${result.attachMessage}` : 'Photo task saved. Reading the photo…');
    } finally {
      setSaving(false);
    }
  }

  const hasText = text.trim().length > 0;

  return (
    <View style={styles.wrap}>
      {preview && preview.tokens.length > 0 ? (
        <View style={styles.chips} accessibilityLabel="Understood">
          {preview.tokens.map((token) => (
            <View key={`${token.kind}-${token.start}`} style={[styles.chip, { backgroundColor: theme.accentSoft }]}>
              <Icon name={TOKEN_ICON[token.kind]} size={13} color={theme.accent} />
              <ThemedText type="caption" style={{ color: theme.accent }}>
                {token.label}
              </ThemedText>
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
                <Icon name="x" size={13} color={theme.accent} />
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
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {error}
        </ThemedText>
      ) : null}
      {notice && !error ? (
        <ThemedText type="small" role="status" themeColor="textSecondary">
          {notice}
        </ThemedText>
      ) : null}
      <View
        style={[
          styles.composer,
          {
            backgroundColor: theme.backgroundElement,
            borderColor: focused ? theme.accent : theme.border,
            boxShadow: focused ? `${shadows.focus}, ${shadows.card}` : shadows.card,
          },
        ]}>
        <Icon name="sparkles" size={18} color={focused || hasText ? theme.accent : theme.textTertiary} />
        <ThemedTextInput
          ref={input}
          bare
          style={styles.input}
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChangeText={(next) => {
            setText(next);
            setNotice(null);
            if (!next.trim()) {
              setIgnored([]);
              setRemoved([]);
            }
          }}
          onSubmitEditing={submit}
          placeholder="Add a task — dentist tomorrow 3pm !!!"
          accessibilityLabel="Capture a task"
          returnKeyType="done"
          enterKeyHint="done"
          autoCapitalize="sentences"
          autoCorrect
          {...keepFocusOnSubmit}
        />
        {text === '' ? (
          <IconButton
            icon="notes"
            size="sm"
            role="link"
            accessibilityLabel="From meeting notes"
            accessibilityHint="Paste a meeting's notes and get its action items as tasks"
            onPress={() => router.push('/meeting-notes/new')}
          />
        ) : null}
        <IconButton
          icon="image"
          size="sm"
          disabled={saving}
          accessibilityLabel="Add photo"
          accessibilityHint={text.trim() ? 'Capture a photo with what you typed as its note' : 'Capture a photo or screenshot as a task'}
          onPress={() => void addPhoto(pickPhoto)}
        />
        {Platform.OS !== 'web' ? (
          <IconButton
            icon="camera"
            size="sm"
            disabled={saving}
            accessibilityLabel="Take photo"
            accessibilityHint="Take a photo and capture it as a task"
            onPress={() => void addPhoto(takePhoto)}
          />
        ) : null}
        {hasText ? (
          <IconButton icon="arrowUp" size="sm" variant="primary" disabled={saving} accessibilityLabel="Save task" onPress={() => void submit()} />
        ) : null}
      </View>
    </View>
  );
}

/** Icons for the parsed parts of a capture (dates, priority, list, tag…). */
const TOKEN_ICON: Record<TokenKind, IconName> = {
  date: 'calendar',
  time: 'clock',
  priority: 'flag',
  list: 'list',
  tag: 'hash',
  repeat: 'repeat',
  reminder: 'bell',
  waiting: 'hourglass',
};

const styles = StyleSheet.create({
  wrap: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.two + 2,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    minHeight: 54,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.xl,
    borderWidth: 1,
    ...webOnly<ViewStyle>({ transitionProperty: 'border-color, box-shadow', transitionDuration: '160ms' }),
  },
  input: {
    flex: 1,
    paddingVertical: Spacing.three,
    paddingLeft: Spacing.two,
    fontSize: 16,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.pill,
  },
});
