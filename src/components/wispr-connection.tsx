import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { disconnectWispr, fetchWisprConnection, startWisprSignIn } from '@/lib/wispr-api';
import { connectionText, signInResultText, type WisprConnection as Connection } from '@/lib/wispr-connection';

type Props = {
  /** The ?wispr= result Wispr's redirect brought back, shown once. */
  result?: string;
  onResultShown?: () => void;
};

/**
 * Account's Wispr Flow section (S-12): connect, reconnect after an expired sign-in, disconnect.
 * The sign-in finishes on the server, so the status is re-read whenever the app comes back to
 * the foreground (e.g. after the sign-in page closes).
 */
export function WisprConnection({ result, onResultShown }: Props) {
  const theme = useTheme();
  const [connection, setConnection] = useState<Connection | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  // The redirect's result, read once when Account opens; later messages replace it.
  const [message, setMessage] = useState<string | null>(() => signInResultText(result));

  const load = useCallback(() => {
    void fetchWisprConnection().then((next) => {
      setConnection(next);
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    load();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => sub.remove();
  }, [load]);

  // Drop ?wispr= from the URL so a reload doesn't repeat the message.
  useEffect(() => {
    if (signInResultText(result)) onResultShown?.();
  }, [result, onResultShown]);

  async function connect() {
    if (Platform.OS !== 'web') {
      setMessage('Connect Wispr Flow from the Kairos web app on this device for now.');
      return;
    }
    setBusy(true);
    setMessage(null);
    const started = await startWisprSignIn(globalThis.location.origin);
    if ('error' in started) {
      setBusy(false);
      setMessage(started.error);
      return;
    }
    // Same window: Wispr sends the owner back to /account?wispr=… when the sign-in is done.
    globalThis.location.assign(started.url);
  }

  async function disconnect() {
    setBusy(true);
    setMessage(null);
    const ok = await disconnectWispr();
    setBusy(false);
    if (!ok) setMessage("Couldn't disconnect. Try again.");
    load();
  }

  const expired = connection?.status === 'expired';
  const statusText = !loaded ? 'Checking…' : connection === undefined ? "Couldn't check the connection." : connectionText(connection, new Date());

  return (
    <ThemedView style={styles.section}>
      <ThemedText type="smallBold">Meeting notes</ThemedText>
      <ThemedView type="backgroundElement" style={styles.row}>
        <ThemedView type="backgroundElement" style={styles.rowTop}>
          <ThemedText type="small">Wispr Flow</ThemedText>
          <ThemedText type="smallBold" style={expired ? { color: theme.accent } : undefined}>
            {statusText}
          </ThemedText>
        </ThemedView>
        <ThemedText type="small" themeColor="textSecondary">
          Action items from Notetaker meetings become tasks; others&apos; become waiting-for.
        </ThemedText>
        {message ? <ThemedText type="small">{message}</ThemedText> : null}
        {loaded && (!connection || expired) ? (
          <Pressable role="link" onPress={() => router.push('/meeting-notes/new')}>
            <ThemedText type="small">
              {expired ? 'Wispr disconnected · ' : 'No Wispr? '}
              <ThemedText type="small" style={{ color: theme.accent }}>
                Paste meeting notes instead
              </ThemedText>
            </ThemedText>
          </Pressable>
        ) : null}
        {loaded && connection !== undefined ? (
          <ThemedView type="backgroundElement" style={styles.actions}>
            {!connection || expired ? (
              <Pressable
                role="button"
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={connect}
                style={[styles.button, { backgroundColor: theme.background }]}>
                <ThemedText type="smallBold" style={{ color: theme.accent }}>
                  {expired ? 'Reconnect' : 'Connect Wispr Flow'}
                </ThemedText>
              </Pressable>
            ) : null}
            {connection ? (
              <Pressable
                role="button"
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={disconnect}
                style={[styles.button, { backgroundColor: theme.background }]}>
                <ThemedText type="small">Disconnect</ThemedText>
              </Pressable>
            ) : null}
          </ThemedView>
        ) : null}
      </ThemedView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  row: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  rowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  button: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two,
  },
});
