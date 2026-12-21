import { type ReactNode, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTasks } from '@/hooks/use-tasks';
import { useTheme } from '@/hooks/use-theme';
import { elapsedMinutes, isLongRun, openTimer, parseMinutes, TIMER_CAP_MINUTES, type TimeEntry } from '@/lib/time-entries';

const CAP_HOURS = TIMER_CAP_MINUTES / 60;

/**
 * Asked before a run longer than 4 hours is stopped (S-19): keep 4 h (the run ends at the
 * 4-hour mark), or enter the real time. Nothing is written until the owner answers.
 */
export function LongRunPrompt({ entry, onDone }: { entry: TimeEntry; onDone: () => void }) {
  const theme = useTheme();
  const { stopTimer } = useTasks();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hours = Math.floor(elapsedMinutes(entry, new Date()) / 60);

  async function finish(realMinutes?: number) {
    // Stops only this run: if another device stopped it, or a newer run synced in, nothing happens.
    try {
      await stopTimer(realMinutes === undefined ? { id: entry.id } : { id: entry.id, realMinutes });
    } catch {
      return setError("Couldn't save on this device. Try again.");
    }
    onDone();
  }

  function saveReal() {
    const minutes = parseMinutes(text);
    if (minutes === null) return setError('Type a time up to 24 h, e.g. 90 or 1h 30m.');
    void finish(minutes);
  }

  return (
    <View role="alert" style={[styles.box, { borderColor: theme.accent }]}>
      <ThemedText type="small">
        Timer ran {hours} h — keep {CAP_HOURS} h or enter the real time?
      </ThemedText>
      <View style={styles.row}>
        <Pressable
          role="button"
          onPress={() => void finish()}
          style={[styles.button, { backgroundColor: theme.accent }]}>
          <ThemedText type="smallBold" style={{ color: theme.onAccent }}>
            Keep {CAP_HOURS} h
          </ThemedText>
        </Pressable>
      </View>
      <View style={styles.row}>
        <ThemedTextInput
          value={text}
          onChangeText={(next) => {
            setText(next);
            setError(null);
          }}
          onSubmitEditing={saveReal}
          placeholder="Real time — e.g. 1h 30m or 90"
          accessibilityLabel="Real time spent"
          autoCapitalize="none"
          style={styles.input}
        />
        <Pressable role="button" hitSlop={8} onPress={saveReal}>
          <ThemedText type="smallBold" style={{ color: theme.accent }}>
            Save
          </ThemedText>
        </Pressable>
      </View>
      {error ? (
        <ThemedText type="small" style={{ color: theme.accent }}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

/**
 * The running timer and a Stop that asks first when the run is over 4 hours. Render `prompt`
 * next to the Stop control.
 */
export function useStopControl(): { open: TimeEntry | null; stop: () => void; prompt: ReactNode } {
  const theme = useTheme();
  const { timeEntries, stopTimer } = useTasks();
  const open = openTimer(timeEntries);
  const [asking, setAsking] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const stop = () => {
    if (!open) return;
    setFailed(false);
    if (isLongRun(open, new Date())) setAsking(open.id);
    else stopTimer({ id: open.id }).catch(() => setFailed(true));
  };
  const prompt =
    open && asking === open.id ? (
      <LongRunPrompt entry={open} onDone={() => setAsking(null)} />
    ) : failed ? (
      <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
        Couldn&apos;t save on this device. Try again.
      </ThemedText>
    ) : null;
  return { open, stop, prompt };
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  button: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  input: {
    flex: 1,
  },
});
