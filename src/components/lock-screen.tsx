import { useState } from 'react';
import { StyleSheet, TextInput } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { GateScreen } from '@/components/gate-screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { enroll, verify } from '@/lib/device-unlock';
import { reproveOwner } from '@/lib/session';

type Mode = 'faceId' | 'password' | 'reenroll';

/**
 * Shown when the device lock is on. Face ID needs a tap (WebAuthn requires a user
 * gesture). If Face ID fails or the credential is gone, the Kairos password unlocks
 * without signing out and offers to set Face ID up again.
 */
export function LockScreen({
  ownerId,
  email,
  onUnlocked,
}: {
  ownerId: string;
  email: string;
  onUnlocked: () => void;
}) {
  const theme = useTheme();
  const [mode, setMode] = useState<Mode>('faceId');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [faceIdFailed, setFaceIdFailed] = useState(false);
  const [password, setPassword] = useState('');

  async function unlockWithFaceId() {
    setPending(true);
    setMessage(null);
    const result = await verify(ownerId);
    setPending(false);
    if (result === 'ok') {
      onUnlocked();
      return;
    }
    setFaceIdFailed(true);
    setMessage(
      result === 'missing'
        ? 'Face ID isn’t set up on this device any more. Use your password.'
        : 'Face ID didn’t unlock Kairos. Try again or use your password.',
    );
  }

  async function unlockWithPassword() {
    if (!password || pending) return;
    setPending(true);
    setMessage(null);
    const result = await reproveOwner(password);
    setPending(false);
    if (!result.ok) {
      setMessage(result.message === 'Email or password is incorrect' ? 'Password is incorrect' : result.message);
      return;
    }
    setPassword('');
    setMode('reenroll');
  }

  async function setUpAgain() {
    setPending(true);
    await enroll(ownerId, email);
    setPending(false);
    onUnlocked();
  }

  const error = message ? (
    <ThemedText type="small" style={{ color: theme.accent }} role="alert">
      {message}
    </ThemedText>
  ) : null;

  if (mode === 'reenroll') {
    return (
      <GateScreen title="Set up Face ID again?" subtitle="Your password worked. Set up Face ID so next time a glance unlocks Kairos.">
        <ActionButton label={pending ? 'Waiting for Face ID…' : 'Set up Face ID'} onPress={setUpAgain} disabled={pending} />
        <ActionButton label="Not now" variant="secondary" onPress={onUnlocked} disabled={pending} />
      </GateScreen>
    );
  }

  if (mode === 'password') {
    return (
      <GateScreen title="Kairos is locked" subtitle={`Enter the Kairos password for ${email}.`}>
        <ThemedText type="smallBold" nativeID="lock-password-label">
          Password
        </ThemedText>
        <TextInput
          accessibilityLabelledBy="lock-password-label"
          aria-label="Password"
          style={[
            styles.input,
            { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}
          value={password}
          onChangeText={setPassword}
          autoComplete="current-password"
          textContentType="password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          returnKeyType="go"
          onSubmitEditing={unlockWithPassword}
          editable={!pending}
        />
        {error}
        <ActionButton
          label={pending ? 'Checking…' : 'Unlock'}
          onPress={unlockWithPassword}
          disabled={pending || password.length === 0}
        />
        <ActionButton
          label="Back to Face ID"
          variant="secondary"
          onPress={() => {
            setMode('faceId');
            setMessage(null);
          }}
          disabled={pending}
        />
      </GateScreen>
    );
  }

  return (
    <GateScreen title="Kairos is locked" subtitle="Tap to unlock with Face ID.">
      {error}
      <ActionButton
        label={pending ? 'Waiting for Face ID…' : faceIdFailed ? 'Try Face ID again' : 'Unlock with Face ID'}
        onPress={unlockWithFaceId}
        disabled={pending}
      />
      <ActionButton
        label="Use password"
        variant="secondary"
        onPress={() => {
          setMode('password');
          setMessage(null);
        }}
        disabled={pending}
      />
    </GateScreen>
  );
}

const styles = StyleSheet.create({
  input: {
    fontSize: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
  },
});
