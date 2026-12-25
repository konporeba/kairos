import { router, useFocusEffect } from 'expo-router';
import { type ComponentRef, useCallback, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, type ViewStyle } from 'react-native';

import { IconButton } from '@/components/button';
import { CapturePreview } from '@/components/capture-preview';
import { DatePicker } from '@/components/date-picker';
import { Icon, type IconName } from '@/components/icon';
import { type MenuItem, MenuSheet } from '@/components/sheet';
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
import { EMPTY_WHEN, type WhenValue, whenEdit, whenLabel, whenOf } from '@/lib/date-picker';
import { liveTags } from '@/lib/tags';
import { displayName, iconFor } from '@/lib/list-icons';
import { localDay } from '@/lib/tasks';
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
 * While the field is in use, a TickTick-style toolbar sets priority, list and tags by writing
 * the same words a capture understands ("!!", "~Work", "#client"), so what is tapped and what is
 * typed are saved the same way. Its date button opens the date picker (day, time, duration,
 * reminders, repeat): the picked value replaces the date words in the text and is saved as the
 * owner's, unless a date is typed again after it.
 */
export function CaptureBar({
  listId = null,
  tagIds = [],
  projectId = null,
  placeholder = 'Add a task — dentist tomorrow 3pm !!!',
  dueTomorrow = false,
}: {
  listId?: string | null;
  tagIds?: string[];
  projectId?: string | null;
  placeholder?: string;
  /** Captured in Tomorrow: due tomorrow unless the text names a date. */
  dueTomorrow?: boolean;
}) {
  const theme = useTheme();
  const shadows = useShadows();
  const [focused, setFocused] = useState(false);
  // The toolbar stays a moment after the field loses focus, so a tap on it still lands.
  const [toolsShown, setToolsShown] = useState(false);
  const hideTools = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [picker, setPicker] = useState<'date' | 'priority' | 'list' | 'tag' | null>(null);
  const { capture, lists, tags, syncState } = useTasks();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState('');
  const [ignored, setIgnored] = useState<Ignore[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const capturePhoto = usePhotoCapture();
  const [notice, setNotice] = useState<string | null>(null);
  // Dates, reminders and repeat picked in the date picker (TickTick's calendar button). Words in
  // the text still win: typing "fri" after picking uses Friday.
  const [when, setWhen] = useState<WhenValue | null>(null);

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
      const dated = dueTomorrow && !preview?.dueDate && !when?.dueDate ? `${text.trimEnd()} tomorrow` : text;
      const picked = when ? whenEdit(whenOf({ dueDate: null, dueTime: null }), when) : undefined;
      await capture(dated, ignored, { listId, tagIds, projectId, declined, picked }); // resolves once stored on the device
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
    setWhen(null);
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

  /** Writes a toolbar choice into the text, replacing words of the same kind already there. */
  function applyToken(kind: TokenKind, token: string | null) {
    let next = text;
    for (const t of [...(preview?.tokens ?? [])].filter((x) => x.kind === kind).sort((a, b) => b.start - a.start)) {
      next = next.slice(0, t.start) + next.slice(t.end);
    }
    next = next.replace(/\s{2,}/g, ' ').trimEnd();
    if (token) next = `${next}${next ? ' ' : ''}${token}`;
    setText(`${next} `);
    setIgnored((was) => was.filter((i) => i !== kind));
    setTimeout(() => input.current?.focus(), 30);
  }

  const listWord = (name: string) => `~${name.replace(/\s+/g, '')}`;
  const tagWord = (name: string) => `#${name.replace(/\s+/g, '')}`;
  const menus: Record<'priority' | 'list' | 'tag', { title: string; items: MenuItem[] }> = {
    priority: {
      title: 'Priority',
      items: [
        { key: 'high', label: 'High', hint: 'Urgent and important', icon: 'flag', iconColour: theme.q1, onPress: () => applyToken('priority', '!!!') },
        { key: 'medium', label: 'Medium', hint: 'Important; urgent as the due date nears', icon: 'flag', iconColour: theme.q2, onPress: () => applyToken('priority', '!!') },
        { key: 'low', label: 'Low', hint: 'Not important', icon: 'flag', iconColour: theme.q4, onPress: () => applyToken('priority', '!') },
        { key: 'none', label: 'None', hint: 'Kairos decides', icon: 'sparkles', onPress: () => applyToken('priority', null) },
      ],
    },
    list: {
      title: 'Move to list',
      items: [
        ...lists
          .filter((l) => !l.deletedAt)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((l) => ({ key: l.id, label: displayName(l.name), icon: iconFor(l, 'list'), onPress: () => applyToken('list', listWord(l.name)) })),
        { key: 'none', label: listId ? 'This list' : 'Inbox', icon: 'inbox', onPress: () => applyToken('list', null) },
      ],
    },
    tag: {
      title: 'Add a tag',
      items: liveTags(tags)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => ({
          key: t.id,
          label: displayName(t.name),
          icon: iconFor(t, 'tag'),
          selected: preview?.tags.some((x) => x.id === t.id),
          onPress: () => {
            setText(`${text.trimEnd()}${text.trim() ? ' ' : ''}${tagWord(t.name)} `);
            setTimeout(() => input.current?.focus(), 30);
          },
        })),
    },
  };
  const tokenOf = (kind: TokenKind) => preview?.tokens.find((t) => t.kind === kind)?.label;
  const today = localDay(new Date());
  const typedDate = !!preview?.dueDate;
  const dateLabel = tokenOf('date') ?? (when?.dueDate && !typedDate ? whenLabel(when, today) : null);

  /** What the picker opens on: the picked value, or what the text says. */
  const pickerValue = (): WhenValue =>
    when && !typedDate
      ? when
      : {
          ...EMPTY_WHEN,
          dueDate: preview?.dueDate ?? null,
          dueTime: preview?.dueTime ?? null,
          reminders: preview?.reminders ?? [],
          repeat: preview?.dueDate ? whenOf({ dueDate: preview.dueDate, dueTime: null, repeatRule: preview.repeatRule }).repeat : null,
        };

  /** OK in the picker: the date words leave the text, the picked value takes their place. */
  function applyPicked(next: WhenValue) {
    let rest = text;
    const dateKinds: TokenKind[] = ['date', 'time', 'repeat', 'reminder'];
    for (const t of [...(preview?.tokens ?? [])].filter((x) => dateKinds.includes(x.kind)).sort((a, b) => b.start - a.start)) {
      rest = rest.slice(0, t.start) + rest.slice(t.end);
    }
    rest = rest.replace(/\s{2,}/g, ' ').trimEnd();
    setText(rest ? `${rest} ` : '');
    setIgnored((was) => was.filter((i) => !dateKinds.includes(i as TokenKind)));
    setWhen(next.dueDate ? next : null);
    setPicker(null);
    setTimeout(() => input.current?.focus(), 30);
  }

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
          onFocus={() => {
            setFocused(true);
            if (hideTools.current) clearTimeout(hideTools.current);
            setToolsShown(true);
          }}
          onBlur={() => {
            setFocused(false);
            hideTools.current = setTimeout(() => setToolsShown(false), 250);
          }}
          onChangeText={(next) => {
            setText(next);
            setNotice(null);
            if (!next.trim()) {
              setIgnored([]);
              setRemoved([]);
            }
          }}
          onSubmitEditing={submit}
          placeholder={placeholder}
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
      {toolsShown || hasText || picker ? (
        <View style={styles.tools} role="toolbar" accessibilityLabel="Task details">
          <ToolButton icon="calendar" label={dateLabel ?? 'Date'} active={!!dateLabel} onPress={() => setPicker('date')} />
          <ToolButton icon="flag" label={tokenOf('priority') ?? 'Priority'} active={!!tokenOf('priority')} onPress={() => setPicker('priority')} />
          <ToolButton icon="list" label={tokenOf('list') ?? 'List'} active={!!tokenOf('list')} onPress={() => setPicker('list')} />
          {liveTags(tags).length > 0 ? <ToolButton icon="hash" label="Tag" active={!!tokenOf('tag')} onPress={() => setPicker('tag')} /> : null}
        </View>
      ) : null}
      {picker === 'date' ? (
        <DatePicker
          visible
          now={new Date()}
          value={pickerValue()}
          onDone={applyPicked}
          onClose={() => {
            setPicker(null);
            setTimeout(() => input.current?.focus(), 30);
          }}
        />
      ) : picker ? (
        <MenuSheet
          visible
          title={menus[picker].title}
          items={menus[picker].items}
          onClose={() => {
            setPicker(null);
            setTimeout(() => input.current?.focus(), 30);
          }}
        />
      ) : null}
    </View>
  );
}

/** A toolbar chip: icon and what is set (or the field's name). */
function ToolButton({ icon, label, active, onPress }: { icon: IconName; label: string; active: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      accessibilityLabel={active ? `${label}, change` : `Set ${label.toLowerCase()}`}
      onPress={onPress}
      style={(state) => [
        styles.tool,
        { backgroundColor: active ? theme.accentSoft : theme.backgroundElement, borderColor: active ? 'transparent' : theme.border },
        state.pressed ? { opacity: 0.8 } : null,
        webOnly<ViewStyle>({ cursor: 'pointer' }),
      ]}>
      <Icon name={icon} size={14} color={active ? theme.accent : theme.textSecondary} />
      <ThemedText type="caption" numberOfLines={1} style={{ color: active ? theme.accent : theme.textSecondary }}>
        {label}
      </ThemedText>
    </Pressable>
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
  tools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  tool: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 30,
    maxWidth: 180,
    paddingHorizontal: Spacing.two + 2,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
});
