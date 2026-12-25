import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppearanceSettings } from '@/components/appearance-settings';
import { Backdrop } from '@/components/backdrop';
import { BuildVersion } from '@/components/build-version';
import { Card } from '@/components/card';
import { ConnectedTools } from '@/components/connected-tools';
import { Icon, type IconName } from '@/components/icon';
import { useLockGate } from '@/components/lock-gate';
import { FollowUpTime } from '@/components/follow-up-time';
import { ReminderDevices } from '@/components/reminder-devices';
import { ResearchArea } from '@/components/research-area';
import { ReviewTime } from '@/components/review-time';
import { ScheduledJobs } from '@/components/scheduled-jobs';
import { StorageUsage } from '@/components/storage-usage';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { OwnerNames } from '@/components/owner-names';
import { TickTickImport } from '@/components/ticktick-import';
import { TwoColumns } from '@/components/two-columns';
import { WisprConnection } from '@/components/wispr-connection';
import { WorkHours } from '@/components/work-hours';
import { ScreenHeader } from '@/components/screen-header';
import { SettingsGroup } from '@/components/settings-group';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { hasPending } from '@/hooks/use-tasks';
import { signOutEverywhere, signOutThisDevice, useOwnerId, useOwnerSession } from '@/lib/session';
import { webOnly } from '@/lib/web-style';

const EVERYWHERE_PROMPT = 'This signs Kairos out on every device, including this one. You will need your password on each device again.';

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
  const { wispr, import: importParam } = useLocalSearchParams<{ wispr?: string; import?: string }>();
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

  const email = session?.user.email ?? '…';

  return (
    <ThemedView style={styles.container}>
      <Backdrop />
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <ScreenHeader back rail onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} kicker="Settings" title="Your Kairos, your way." marked="your way." />

          {importParam === '1' ? (
            <SettingsGroup title="Bring your tasks over" icon="download">
              <TickTickImport startOpen />
            </SettingsGroup>
          ) : null}

          <TwoColumns
            gap={Spacing.four}
            left={
              <>
                <Card style={styles.profile}>
                  <View style={[styles.avatar, { backgroundColor: theme.ink }]}>
                    <ThemedText type="headline" style={{ color: theme.onInk }}>
                      {email.slice(0, 1).toUpperCase()}
                    </ThemedText>
                  </View>
                  <View style={styles.flex}>
                    <ThemedText type="caption" themeColor="textSecondary">
                      Signed in as
                    </ThemedText>
                    <ThemedText type="smallBold" numberOfLines={1}>
                      {email}
                    </ThemedText>
                  </View>
                  <Icon name="lock" size={16} color={theme.textTertiary} />
                </Card>

                <SettingsGroup title="Appearance" icon="sun">
                  <AppearanceSettings />
                </SettingsGroup>

                <SettingsGroup title="Notifications" icon="bell">
                  <ReminderDevices />
                  <FollowUpTime />
                  <ReviewTime />
                </SettingsGroup>

                <SettingsGroup title="Planning" icon="calendar">
                  <WorkHours />
                  <ResearchArea />
                </SettingsGroup>
              </>
            }
            right={
              <>
                <SettingsGroup title="Connections" icon="link">
                  <WisprConnection result={wispr} onResultShown={clearWisprResult} />
                  <OwnerNames />
                  <ConnectedTools />
                </SettingsGroup>

                {importParam === '1' ? null : (
                  <SettingsGroup title="Bring your tasks over · for now" icon="download">
                    <TickTickImport />
                  </SettingsGroup>
                )}

                <SettingsGroup title="Kairos" icon="layers">
                  <LinkRow icon="sprout" title="Habits" hint="Check-ins, streaks and reminders" onPress={() => router.navigate('/habits')} />
                  <LinkRow icon="users" title="Meetings" hint="Read from Wispr Flow, and the tasks made from them" onPress={() => router.push('/meeting-notes')} />
                  <LinkRow icon="sparkles" title="AI activity" hint="What the AI and your tools changed, with Undo" onPress={() => router.push('/ai-activity')} />
                </SettingsGroup>

                <SettingsGroup title="System" icon="activity">
                  <ScheduledJobs />
                  <StorageUsage />
                </SettingsGroup>

                <SettingsGroup title="Security" icon="lock">
                  {canLock ? <LinkRow icon="lock" title="Lock now" hint="Face ID unlocks it again" disabled={pending} onPress={lockNow} /> : null}
                  {canLock ? <LinkRow icon="x" title="Turn off Face ID lock" hint="This device; Kairos offers it again next time you open it" disabled={pending} onPress={turnOff} /> : null}
                  <LinkRow icon="logout" title="Sign out" hint="This device only" disabled={pending} onPress={handleSignOut} />
                  <LinkRow icon="alert" title="Sign out everywhere" hint="Every device, e.g. if a phone is lost" tone="danger" disabled={pending} onPress={handleSignOutEverywhere} />
                </SettingsGroup>
              </>
            }
          />

          <BuildVersion style={styles.version} />
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

/** A settings row that opens a screen or runs an action. */
function LinkRow({ icon, title, hint, onPress, disabled = false, tone }: { icon: IconName; title: string; hint: string; onPress: () => void; disabled?: boolean; tone?: 'danger' }) {
  const theme = useTheme();
  const fg = tone === 'danger' ? theme.danger : theme.text;
  return (
    <Pressable
      role="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.row,
        { backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? theme.backgroundSelected : theme.backgroundElement, opacity: disabled ? 0.5 : 1 },
        webOnly<ViewStyle>({ cursor: 'pointer', transition: 'background-color 120ms ease' }),
      ]}>
      <View style={[styles.rowIcon, { backgroundColor: tone === 'danger' ? theme.dangerSoft : theme.backgroundSelected }]}>
        <Icon name={icon} size={16} color={tone === 'danger' ? theme.danger : theme.textSecondary} />
      </View>
      <View style={styles.flex}>
        <ThemedText type="smallBold" style={{ color: fg }}>
          {title}
        </ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">
          {hint}
        </ThemedText>
      </View>
      <Icon name="chevronRight" size={16} color={theme.textTertiary} />
    </Pressable>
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
  },
  content: {
    paddingHorizontal: Spacing.three + Spacing.one,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.six,
    gap: Spacing.four,
  },
  flex: {
    flex: 1,
  },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three - 4,
    paddingVertical: Spacing.three - 4,
    paddingHorizontal: Spacing.three,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: Radius.sm + 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  version: {
    textAlign: 'center',
  },
});
