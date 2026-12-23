import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ChatMessageView } from '@/components/chat-message';
import { ChatWorking } from '@/components/chat-working';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { ThemedView } from '@/components/themed-view';
import { showActions, showUndo, UndoToast } from '@/components/undo-toast';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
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
  const { taskId: param } = useLocalSearchParams<{ taskId?: string }>();
  const taskId = typeof param === 'string' && param ? param : null;
  const { taskById, syncState, sync, undoAi, restore, currentAiChanges, aiChanges } = useTasks();
  const task = taskId ? taskById.get(taskId) : null;
  const offline = syncState === 'offline';

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState('');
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
  const accent = (on: boolean) => (on ? { color: theme.accent } : undefined);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={styles.safeArea}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.header}>
            <View style={styles.row}>
              <Pressable role="link" onPress={goBack}>
                <ThemedText type="small" style={accent(true)}>
                  ‹ Back
                </ThemedText>
              </Pressable>
              <Pressable role="button" disabled={busy || messages.length === 0} accessibilityState={{ disabled: busy || messages.length === 0 }} onPress={newChat}>
                <ThemedText type="small" themeColor={busy || messages.length === 0 ? 'textSecondary' : undefined} style={accent(!busy && messages.length > 0)}>
                  New chat
                </ThemedText>
              </Pressable>
            </View>
            <ThemedText type="subtitle" numberOfLines={2}>
              {chatTitle(task)}
            </ThemedText>
          </View>

          <ScrollView
            ref={scroll}
            style={styles.flex}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
            {loaded && messages.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                {task
                  ? 'Ask about this task or its research, or ask for a change.'
                  : "Ask about your tasks (\u201Cwhat's due this week?\u201D) or ask for a change (\u201Cmove the dentist task to Friday\u201D)."}
              </ThemedText>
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
              <ThemedText type="small" themeColor="textSecondary" role="alert">
                {notice}
              </ThemedText>
            ) : null}
          </ScrollView>

          <View style={styles.inputRow}>
            <ThemedTextInput
              style={styles.input}
              multiline
              value={text}
              onChangeText={setText}
              maxLength={MAX_MESSAGE}
              editable={!busy && !offline && !capped}
              placeholder={offline ? OFFLINE_TEXT : capped ? CAP_TEXT : 'Message'}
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
            <Pressable role="button" accessibilityLabel="Send" accessibilityState={{ disabled: !canSend }} disabled={!canSend} onPress={() => void send(text)} style={styles.send}>
              <ThemedText type="smallBold" themeColor={canSend ? undefined : 'textSecondary'} style={accent(canSend)}>
                Send
              </ThemedText>
            </Pressable>
          </View>
          {offline ? (
            <ThemedText type="small" themeColor="textSecondary">
              {OFFLINE_TEXT}
            </ThemedText>
          ) : null}
        </KeyboardAvoidingView>
        <UndoToast />
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  safeArea: { flex: 1, maxWidth: MaxContentWidth, paddingHorizontal: Spacing.three, paddingTop: Spacing.four, paddingBottom: Spacing.two },
  flex: { flex: 1 },
  header: { gap: Spacing.half, paddingBottom: Spacing.two },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  content: { gap: Spacing.three, paddingVertical: Spacing.two },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, paddingTop: Spacing.two },
  input: { flex: 1, maxHeight: 140 },
  send: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.one },
});
