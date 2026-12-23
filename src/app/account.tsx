import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ConnectedTools } from '@/components/connected-tools';
import { useLockGate } from '@/components/lock-gate';
import { FollowUpTime } from '@/components/follow-up-time';
import { ReminderDevices } from '@/components/reminder-devices';
import { ResearchArea } from '@/components/research-area';
import { ReviewTime } from '@/components/review-time';
import { ScheduledJobs } from '@/components/scheduled-jobs';
import { StorageUsage } from '@/components/storage-usage';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { WisprConnection } from '@/components/wispr-connection';
import { WorkHours } from '@/components/work-hours';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { hasPending } from '@/hooks/use-tasks';
import { signOutEverywhere, signOutThisDevice, useOwnerId, useOwnerSession } from '@/lib/session';

const EVERYWHERE_PROMPT =
  'This signs Kairos out on every device, including this one. You will need your password on each device again.';

function confirmEverywhere(): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(globalThis.confirm?.(`Sign out everywhere?\n\n${EVERYWHERE_PROMPT}`) ?? false);
  }
  return new Promise((resolve) =>
    Alert.alert('Sign out everywhere?', EVERYWHERE_PROMPT, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Sign out everywhere', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

function unsyncedPrompt(count: number): string {
  return `${count} ${count === 1 ? "change hasn't" : "changes haven't"} synced yet. They stay on this device and sync when you sign in again.`;
}

/** Asks before signing out while changes wait to sync; true when there are none. */
async function confirmUnsynced(ownerId: string): Promise<boolean> {
  let count = 0;
  try {
    count = await hasPending(ownerId);
  } catch {
    count = 0;
  }
  if (count === 0) return true;
  const prompt = unsyncedPrompt(count);
  if (Platform.OS === 'web') {
    return globalThis.confirm?.(`Sign out with unsynced changes?\n\n${prompt}`) ?? false;
  }
  return new Promise((resolve) =>
    Alert.alert('Sign out with unsynced changes?', prompt, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Sign out', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

function notify(message: string) {
  if (Platform.OS === 'web') globalThis.alert?.(message);
  else Alert.alert(message);
}

export default function AccountScreen() {
  const theme = useTheme();
  const { session } = useOwnerSession();
  const ownerId = useOwnerId();
  const { canLock, lockNow, turnOff } = useLockGate();
  const [pending, setPending] = useState(false);
  const { wispr } = useLocalSearchParams<{ wispr?: string }>();
  const clearWisprResult = useCallback(() => router.setParams({ wispr: undefined }), []);

  async function handleSignOut() {
    if (!(await confirmUnsynced(ownerId))) return;
    setPending(true);
    try {
      await signOutThisDevice();
      // The root gate shows the sign-in screen once the session is gone.
    } catch {
      setPending(false);
      notify("Couldn't sign out. Try again.");
    }
  }

  async function handleSignOutEverywhere() {
    if (!(await confirmUnsynced(ownerId))) return;
    if (!(await confirmEverywhere())) return;
    setPending(true);
    try {
      const revoked = await signOutEverywhere();
      if (!revoked) {
        notify("Signed out on this device, but Kairos couldn't reach the server, so other devices are still signed in.");
      }
    } catch {
      setPending(false);
      notify("Couldn't sign out. Try again.");
    }
  }

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Pressable role="link" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
          <ThemedText type="small" style={{ color: theme.accent }}>
            ‹ Today
          </ThemedText>
        </Pressable>

        <ThemedView style={styles.header}>
          <ThemedText type="subtitle">Account</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Signed in as {session?.user.email ?? '…'}
          </ThemedText>
        </ThemedView>

        <ReminderDevices />

        <FollowUpTime />

        <ReviewTime />

        <ResearchArea />

        <WisprConnection result={wispr} onResultShown={clearWisprResult} />

        <Pressable
          role="link"
          onPress={() => router.push('/habits' as never)}
          style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="smallBold">Habits</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Habits with check-ins, streaks and reminders
          </ThemedText>
        </Pressable>

        <Pressable
          role="link"
          onPress={() => router.push('/meeting-notes')}
          style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="smallBold">Meetings</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Meetings read from Wispr Flow and the tasks made from them
          </ThemedText>
        </Pressable>

        <ConnectedTools />

        <ScheduledJobs />

        <StorageUsage />

        <WorkHours />

        <Pressable
          role="link"
          onPress={() => router.push('/ai-activity')}
          style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="smallBold">AI activity</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            What the AI and your AI tools changed, and what the AI suggests, with Undo
          </ThemedText>
        </Pressable>

        <ThemedView style={styles.actions}>
          {canLock ? (
            <Pressable
              role="button"
              accessibilityState={{ disabled: pending }}
              disabled={pending}
              onPress={lockNow}
              style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
              <ThemedText type="smallBold">Lock now</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Face ID unlocks it again
              </ThemedText>
            </Pressable>
          ) : null}

          {canLock ? (
            <Pressable
              role="button"
              accessibilityState={{ disabled: pending }}
              disabled={pending}
              onPress={turnOff}
              style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
              <ThemedText type="smallBold">Turn off Face ID lock</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                This device; Kairos offers it again next time you open it
              </ThemedText>
            </Pressable>
          ) : null}

          <Pressable
            role="button"
            accessibilityState={{ disabled: pending }}
            disabled={pending}
            onPress={handleSignOut}
            style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="smallBold">Sign out</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              This device only
            </ThemedText>
          </Pressable>

          <Pressable
            role="button"
            accessibilityState={{ disabled: pending }}
            disabled={pending}
            onPress={handleSignOutEverywhere}
            style={[styles.button, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="smallBold" style={{ color: theme.accent }}>
              Sign out everywhere
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Every device, e.g. if a phone is lost
            </ThemedText>
          </Pressable>
        </ThemedView>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  safeArea: {
    flex: 1,
    maxWidth: MaxContentWidth,
    paddingHorizontal: Spacing.three,
  },
  content: {
    paddingTop: Spacing.four,
    paddingBottom: Spacing.four,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.half,
  },
  actions: {
    gap: Spacing.two,
  },
  button: {
    gap: Spacing.half,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
});
