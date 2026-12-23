import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useAttachments } from '@/hooks/use-attachments';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { isReadingActive, type PhotoReading, READING_POLL_FOR_MS, READING_POLL_MS, readingView } from '@/lib/photo-capture';
import { latestPhotoReading, retryPhotoReading } from '@/lib/photo-reading-api';

/**
 * How the task's photo reading is going (S-14): "Reading the photo…" while the AI reads it (asked
 * every 5 s for up to 3 minutes), nothing once it is done (the result is in the task and in AI
 * activity), "Couldn't read the photo" with the reason and Try again when it failed. A photo still
 * on its way up shows the queue's state. Read from the server, not synced: nothing shows offline.
 */
export function PhotoReadingState({ taskId }: { taskId: string }) {
  const theme = useTheme();
  const { syncState, sync, attachments } = useTasks();
  const { queued } = useAttachments(taskId);
  const [reading, setReading] = useState<{ taskId: string; value: PhotoReading | null } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Bumped by Try again to start a fresh polling window.
  const [pollRound, setPollRound] = useState(0);
  const [stalled, setStalled] = useState(false);
  const mine = reading?.taskId === taskId ? reading.value : null;
  const wasActive = useRef(false);

  const queuedReads = queued.filter((q) => q.readMode !== undefined);
  const attachmentCount = attachments.filter((a) => a.taskId === taskId).length;

  const reload = useCallback(async () => {
    const fresh = await latestPhotoReading(taskId);
    if (fresh !== undefined) setReading({ taskId, value: fresh });
  }, [taskId]);

  // On open, and when a photo to read finishes uploading or its row syncs.
  const queuedCount = queuedReads.length;
  useEffect(() => {
    let live = true;
    void latestPhotoReading(taskId).then((fresh) => {
      if (live && fresh !== undefined) setReading({ taskId, value: fresh });
    });
    return () => {
      live = false;
    };
  }, [taskId, queuedCount, attachmentCount]);

  // While the reading is queued or running: ask again every few seconds, for up to 3 minutes from
  // when it became active (not from when the screen opened: the upload may finish much later).
  const active = isReadingActive(mine);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void reload(), READING_POLL_MS);
    const stop = setTimeout(() => {
      clearInterval(timer);
      setStalled(true);
    }, READING_POLL_FOR_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [active, pollRound, reload]);

  // A reading that just finished changed the task on the server: bring it down.
  useEffect(() => {
    if (wasActive.current && !active) void sync();
    wasActive.current = active;
  }, [active, sync]);

  const view = readingView(mine, queuedReads, syncState !== 'offline');
  if (view.kind === 'none') return null;

  async function tryAgain() {
    if (!mine) return;
    setBusy(true);
    setMessage(null);
    try {
      const refused = await retryPhotoReading(mine);
      if (refused) return setMessage(refused);
      setPollRound((round) => round + 1);
      setStalled(false);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]} role="region" accessibilityLabel="Photo reading">
      {view.kind === 'failed' ? (
        <>
          <ThemedText type="smallBold" role="alert">
            {view.text}
          </ThemedText>
          {view.reason ? (
            <ThemedText type="small" themeColor="textSecondary">
              {view.reason}
            </ThemedText>
          ) : null}
          {view.canRetry ? (
            <Pressable role="button" disabled={busy} onPress={() => void tryAgain()} accessibilityLabel="Try reading the photo again">
              <ThemedText type="smallBold" style={{ color: theme.accent }}>
                {busy ? 'Trying again…' : 'Try again'}
              </ThemedText>
            </Pressable>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              Try again when you’re online.
            </ThemedText>
          )}
        </>
      ) : (
        <ThemedText type="small" role="status" themeColor="textSecondary">
          {view.text}
        </ThemedText>
      )}
      {view.kind === 'reading' && stalled ? (
        <ThemedText type="small" themeColor="textSecondary">
          This is taking a while. It will finish in the background.
        </ThemedText>
      ) : null}
      {message ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {message}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.one,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
