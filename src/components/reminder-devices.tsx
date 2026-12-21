import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { currentEndpoint, pushState, type PushState, turnOffPush, turnOnPush } from '@/lib/push';
import { listDevices, type ReminderDevice, removeDevice, sendTest, type TestResult } from '@/lib/reminder-api';

const STATE_TEXT: Record<PushState, string> = {
  unsupported: "This browser can't show notifications.",
  'needs-install': 'Add Kairos to your Home Screen first (Share → Add to Home Screen), then open it from there.',
  blocked: 'Notifications are blocked for Kairos — allow them in Settings, then come back.',
  off: 'Reminders can notify this device. Kairos asks for permission once.',
  on: 'Reminders notify this device.',
};

function shortDate(iso: string | null): string {
  if (!iso) return 'never';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function testLine(result: TestResult): string {
  if (result.ok) return `${result.label}: sent`;
  if (result.gone) return `${result.label}: no longer subscribed — removed`;
  return `${result.label}: failed${result.status ? ` (${[result.status, result.reason].filter(Boolean).join(' ')})` : ''}`;
}

/**
 * Turning reminders on for this device, the devices that get them, and a test (S-10).
 * Every subscribed device gets every reminder.
 */
export function ReminderDevices() {
  const theme = useTheme();
  const [state, setState] = useState<PushState | null>(null);
  const [devices, setDevices] = useState<ReminderDevice[] | null>(null);
  const [here, setHere] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [results, setResults] = useState<TestResult[] | null>(null);

  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let live = true;
    void Promise.all([pushState(), listDevices(), currentEndpoint()]).then(([s, list, endpoint]) => {
      if (!live) return;
      // Subscribed here but not in the list (removed, maybe on another device): offer Turn on.
      setState(s === 'on' && list !== null && !list.some((d) => d.endpoint === endpoint) ? 'off' : s);
      setDevices(list);
      setHere(endpoint);
    });
    return () => {
      live = false;
    };
  }, [version]);

  function turnOn() {
    // turnOnPush asks for permission first thing, while the tap still counts.
    setBusy(true);
    setMessage(null);
    void turnOnPush().then((result) => {
      setBusy(false);
      setMessage(result.ok ? 'Reminders are on for this device.' : result.reason);
      load();
    });
  }

  async function remove(device: ReminderDevice) {
    setBusy(true);
    // This device: the browser drops its subscription too, or the next open would add it back.
    if (device.endpoint === here) await turnOffPush();
    const ok = await removeDevice(device.id);
    setBusy(false);
    if (!ok) setMessage("Couldn't remove that device. Try again.");
    load();
  }

  async function test() {
    setBusy(true);
    setMessage(null);
    const sent = await sendTest();
    setBusy(false);
    setResults(sent);
    if (!sent) setMessage("Couldn't reach Kairos to send a test. Try again when you're online.");
    else if (sent.length === 0) setMessage('No devices have reminders turned on yet.');
    load();
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="smallBold">Reminders</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {state ? STATE_TEXT[state] : 'Checking this device…'}
      </ThemedText>

      {state === 'off' ? (
        <Pressable
          role="button"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={turnOn}
          style={[styles.action, { backgroundColor: theme.accent }]}>
          <ThemedText type="smallBold" style={{ color: theme.onAccent }}>
            Turn on reminders on this device
          </ThemedText>
        </Pressable>
      ) : null}

      {devices === null ? (
        <ThemedText type="small" themeColor="textSecondary">
          Couldn&apos;t load your devices (offline?).
        </ThemedText>
      ) : devices.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No devices get reminders yet.
        </ThemedText>
      ) : (
        <View style={styles.list} role="list" accessibilityLabel="Devices that get reminders">
          {devices.map((d) => (
            <View key={d.id} style={styles.device} role="listitem">
              <View style={styles.deviceText}>
                <ThemedText type="small">
                  {d.label}
                  {d.endpoint === here ? ' · this device' : ''}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  Added {shortDate(d.createdAt)} · last delivered {shortDate(d.lastSuccessAt)}
                  {d.failureCount > 0 ? ` · ${d.failureCount} failed` : ''}
                </ThemedText>
              </View>
              <Pressable
                role="button"
                accessibilityLabel={`Remove ${d.label}`}
                accessibilityState={{ disabled: busy }}
                disabled={busy}
                onPress={() => void remove(d)}>
                <ThemedText type="small" style={{ color: theme.accent }}>
                  Remove
                </ThemedText>
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {devices && devices.length > 0 ? (
        <Pressable role="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => void test()}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            Send test
          </ThemedText>
        </Pressable>
      ) : null}

      {results && results.length > 0 ? (
        <View accessibilityLiveRegion="polite">
          {results.map((r) => (
            <ThemedText key={r.id} type="small" themeColor="textSecondary">
              {testLine(r)}
            </ThemedText>
          ))}
        </View>
      ) : null}

      {message ? (
        <ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">
          {message}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  action: {
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
  list: {
    gap: Spacing.two,
  },
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  deviceText: {
    flex: 1,
    gap: Spacing.half,
  },
});
