import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Backdrop } from '@/components/backdrop';
import { IconButton } from '@/components/button';
import { ChatMessageView } from '@/components/chat-message';
import { ChatWorking } from '@/components/chat-working';
import { Icon, type IconName } from '@/components/icon';
import { Kicker } from '@/components/kicker';
import { Marked } from '@/components/marked';
import { Pill } from '@/components/pill';
import { BackButton } from '@/components/screen-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showActions, showUndo, UndoToast } from '@/components/undo-toast';
import { MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useShadows, useTheme } from '@/hooks/use-theme';
import { undoNote } from '@/lib/ai-changes';
import {
  allUndone,
  CAP_TEXT,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  chatTitle,
  type Choice,
  errorText,
  MAX_MESSAGE,
  OFFLINE_TEXT,
  retryOf,
  undoIdsFor,
  withResult,
} from '@/lib/chat';
import { clearChat, loadChat, sendChat } from '@/lib/chat-api';
import { webOnly } from '@/lib/web-style';

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

const PENDING_ID = 'pending-owner-message';

/**
 * Chat with tasks (S-17, FR-010, FR-038): questions and changes in plain words. Opened from Today
 * (the general chat) or from a task (?taskId=, that task's chat with its research). Changes to
 * up to 5 tasks apply at once with Undo on the reply; deletes and bigger changes wait for Confirm;
 * an unclear request asks with a button per task. Online only; history is on the server.
 */
export default function ChatScreen() {
  const theme = useTheme();
  const shadows = useShadows();
  const [focused, setFocused] = useState(false);
  // The message box grows with its text, up to 140 px (a multiline field does not on the web).
  const [inputHeight, setInputHeight] = useState(38);
  const { taskId: param, q } = useLocalSearchParams<{ taskId?: string; q?: string }>();
  const taskId = typeof param === 'string' && param ? param : null;
  const { taskById, syncState, sync, undoAi, restore, currentAiChanges, aiChanges } = useTasks();
  const task = taskId ? taskById.get(taskId) : null;
  const offline = syncState === 'offline';

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  // ?q= (from the command palette) fills the message box; the owner still presses Send.
  const [text, setText] = useState(typeof q === 'string' ? q : '');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [capped, setCapped] = useState(false);
  const [undone, setUndone] = useState<Record<string, string>>({});
  const scroll = useRef<ScrollViewInstance>(null);

  async function reload() {
    const rows = await loadChat(taskId);
    if (rows) setMessages(rows);
    setLoaded(true);
  }

  // Read once per conversation opened.
  useEffect(() => {
    let live = true;
    void loadChat(taskId).then((rows) => {
      if (!live) return;
      if (rows) setMessages(rows);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [taskId]);

  /** Runs one request; the reply (or what failed) lands in the conversation. */
  async function run(body: ChatRequest, pending: ChatMessage | null): Promise<ChatResult> {
    setBusy(true);
    setStatus(null);
    setNotice(null);
    if (pending) setMessages((m) => [...m, pending]);
    const result = await sendChat(body, (e) => {
      if (e.type === 'status') setStatus(e.text);
    });
    setMessages((m) => withResult(m, pending?.id ?? null, result));
    if (result.type === 'error') {
      if (result.code === 'cap') setCapped(true);
      if (!result.applied) setNotice(errorText(result));
      // The request may have got further than its answer: read what the server holds.
      if (result.code === 'network' || result.code === 'server' || result.code === 'not_pending') void reload();
    }
    const reply = result.type === 'message' ? result.reply : result.applied;
    if (reply && reply.batch_ids.length > 0) void sync();
    setStatus(null);
    setBusy(false);
    return result;
  }

  async function send(body: string, picked: Choice | null = null) {
    const message = body.trim();
    if (!message || busy || offline || capped) return;
    setText('');
    const pending: ChatMessage = {
      id: PENDING_ID, task_id: taskId, role: 'owner', body: message, status: 'done', choices: null, proposal: null,
      proposal_status: null, batch_ids: [], picked_task_ids: picked?.task_ids ?? null, created_at: new Date().toISOString(),
    };
    const result = await run({ taskId, message, pickedTaskIds: picked?.task_ids ?? null }, pending);
    // Not saved on the server: the text goes back into the field to send again.
    if (result.type === 'error' && !result.owner && !picked) setText(message);
  }

  async function undo(m: ChatMessage) {
    await sync();
    const ids = undoIdsFor(m, currentAiChanges());
    if (ids.length === 0) {
      showActions("Couldn't undo yet — it may not be on this device. Try again, or use AI activity.", [{ label: 'Try again', run: () => void undo(m) }]);
      return;
    }
    const { undone: done, changedSince, deletedTaskIds } = await undoAi(ids);
    if (deletedTaskIds.length > 0) {
      showUndo(deletedTaskIds.length === 1 ? 'Removed a task' : `Removed ${deletedTaskIds.length} tasks`, () => deletedTaskIds.forEach((id) => void restore(id)));
    }
    setUndone((u) => ({ ...u, [m.id]: undoNote(ids.length, done.length, changedSince.length) ?? 'Undone.' }));
  }

  function newChat() {
    showActions('Clear this chat? Changes it made stay, with Undo in AI activity.', [
      {
        label: 'Clear',
        run: () =>
          void clearChat(taskId).then((ok) => {
            if (ok) {
              setMessages([]);
              setUndone({});
              setNotice(null);
            } else setNotice("Couldn't clear the chat now. Try again when online.");
          }),
      },
    ]);
  }

  const last = messages[messages.length - 1];
  const canSend = !busy && !offline && !capped && text.trim().length > 0;
  const starters = task ? TASK_STARTERS : STARTERS;

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={styles.safeArea}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.header}>
            <BackButton onPress={goBack} />
            <View style={styles.titles}>
              <Kicker>{task ? 'About this task' : 'Ask Kairos'}</Kicker>
              <ThemedText type="headline" numberOfLines={1}>
                {chatTitle(task)}
              </ThemedText>
            </View>
            <IconButton
              icon="pencil"
              variant="outline"
              accessibilityLabel="New chat"
              accessibilityHint="Clears this conversation; its changes stay undoable"
              disabled={busy || messages.length === 0}
              onPress={newChat}
            />
          </View>

          <ScrollView
            ref={scroll}
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
            {loaded && messages.length === 0 ? (
              <View style={styles.welcome}>
                <View style={[styles.mark, { backgroundColor: theme.accentSoft }]}>
                  <Icon name="sparkles" size={26} color={theme.accent} />
                </View>
                <ThemedText type="display" style={styles.welcomeTitle}>
                  {task ? 'What about ' : 'What can I '}
                  <Marked>{task ? 'this task?' : 'help with?'}</Marked>
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary" style={styles.welcomeHint}>
                  {task
                    ? 'Ask about it or its research, or ask for a change. Every change can be undone.'
                    : 'Ask about your tasks, or ask for a change in plain words. Every change can be undone; deletes and big changes wait for your Confirm.'}
                </ThemedText>
                <View style={styles.starters}>
                  {starters.map((st) => (
                    <Pressable
                      key={st.text}
                      role="button"
                      accessibilityHint="Sends this question"
                      disabled={busy || offline || capped}
                      onPress={() => void send(st.text)}
                      style={(state) => [
                        styles.starter,
                        {
                          backgroundColor: (state as { hovered?: boolean }).hovered ? theme.backgroundSelected : theme.backgroundElement,
                          borderColor: theme.border,
                          opacity: offline || capped ? 0.5 : 1,
                          transform: [{ scale: state.pressed ? 0.98 : 1 }],
                        },
                        webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease, transform 120ms ease' }),
                      ]}>
                      <Icon name={st.icon} size={16} color={theme.accent} />
                      <ThemedText type="small" style={styles.grow}>
                        {st.text}
                      </ThemedText>
                      <Icon name="arrowUp" size={14} color={theme.textTertiary} />
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}
            {messages.map((m) => (
              <ChatMessageView
                key={m.id}
                message={m}
                active={!busy && !offline && m.id === last?.id}
                undoNote={undone[m.id] ?? null}
                undone={allUndone(m, aiChanges)}
                onPick={(c) => void send(c.label, c)}
                onConfirm={() => void run({ action: 'confirm', messageId: m.id }, null)}
                onCancel={() => void run({ action: 'cancel', messageId: m.id }, null)}
                onUndo={() => void undo(m)}
                onRetry={() => {
                  const ask = retryOf(messages, m.id);
                  if (ask) void send(ask.body, ask.picked_task_ids ? { label: ask.body, task_ids: ask.picked_task_ids } : null);
                }}
              />
            ))}
            {busy ? <ChatWorking status={status} /> : null}
            {notice ? (
              <View style={[styles.notice, { backgroundColor: theme.warningSoft }]}>
                <Icon name="alert" size={15} color={theme.warning} />
                <ThemedText type="small" role="alert" style={[styles.grow, { color: theme.warning }]}>
                  {notice}
                </ThemedText>
              </View>
            ) : null}
          </ScrollView>

          {offline ? <Pill label={OFFLINE_TEXT} icon="offline" tone="warning" mono={false} style={styles.offline} /> : null}
          <View
            style={[
              styles.composer,
              { backgroundColor: theme.backgroundElement, borderColor: focused ? theme.accent : theme.border },
              webOnly<ViewStyle>({ boxShadow: focused ? shadows.focus : shadows.raised, transition: 'border-color 140ms ease, box-shadow 140ms ease' }),
            ]}>
            <ThemedTextInput
              bare
              style={[styles.input, { height: Math.min(140, Math.max(38, inputHeight)) }]}
              onContentSizeChange={(e) => setInputHeight(e.nativeEvent.contentSize.height)}
              multiline
              value={text}
              onChangeText={setText}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              maxLength={MAX_MESSAGE}
              editable={!busy && !offline && !capped}
              placeholder={offline ? OFFLINE_TEXT : capped ? CAP_TEXT : task ? 'Ask about this task…' : 'Ask Kairos anything…'}
              accessibilityLabel="Message"
              onKeyPress={(e) => {
                // Web: Enter sends, Shift+Enter starts a new line.
                const key = e.nativeEvent as { key?: string; shiftKey?: boolean };
                if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey) {
                  (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                  void send(text);
                }
              }}
            />
            <IconButton
              icon="arrowUp"
              variant={canSend ? 'primary' : 'soft'}
              accessibilityLabel="Send"
              disabled={!canSend}
              onPress={() => void send(text)}
            />
          </View>
        </KeyboardAvoidingView>
        <UndoToast />
      </SafeAreaView>
    </ThemedView>
  );
}

const STARTERS: { icon: IconName; text: string }[] = [
  { icon: 'sun', text: 'What should I focus on today?' },
  { icon: 'calendar', text: "What's due this week?" },
  { icon: 'hourglass', text: 'Who am I waiting on, and since when?' },
  { icon: 'alert', text: 'Which tasks keep slipping?' },
];

const TASK_STARTERS: { icon: IconName; text: string }[] = [
  { icon: 'arrowRight', text: "What's the next step?" },
  { icon: 'subtask', text: 'Split this into smaller steps' },
  { icon: 'globe', text: 'Summarise the research' },
];

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.three + Spacing.one, paddingTop: Spacing.three, paddingBottom: Spacing.three },
  flex: { flex: 1 },
  grow: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three - 4, paddingBottom: Spacing.two },
  titles: { flex: 1, gap: 2 },
  content: { gap: Spacing.three, paddingVertical: Spacing.three, flexGrow: 1 },
  welcome: { flex: 1, justifyContent: 'center', gap: Spacing.three - 4, paddingVertical: Spacing.four },
  mark: { width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.one },
  welcomeTitle: { fontSize: 32, lineHeight: 38 },
  welcomeHint: { maxWidth: 480 },
  starters: { gap: Spacing.two, paddingTop: Spacing.three - 4 },
  starter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    minHeight: 48,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two, padding: Spacing.three - 4, borderRadius: Radius.md },
  offline: { alignSelf: 'center', marginBottom: Spacing.two },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.two,
    paddingLeft: Spacing.three + 2,
    paddingRight: 6,
    paddingVertical: 5,
    borderRadius: 26,
    borderWidth: 1,
  },
  input: { flex: 1, fontSize: 16, lineHeight: 22, paddingVertical: 8 },
});
