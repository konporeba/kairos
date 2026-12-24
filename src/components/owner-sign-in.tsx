import { type ComponentRef, useRef, useState } from 'react';
import { StyleSheet, type TextInput } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { GateScreen } from '@/components/gate-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedTextInput } from '@/components/themed-text-input';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { signInOwner } from '@/lib/session';

/** One-time, per-device sign-in for the single owner. There is no sign-up. */
export function OwnerSignIn() {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  const canSubmit = !pending && email.trim().length > 0 && password.length > 0;

  async function submit() {
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    const result = await signInOwner(email, password);
    // On success the root gate swaps this screen out; only failures need state.
    if (!result.ok) {
      setError(result.message);
      setPending(false);
    }
  }

  return (
    <GateScreen title="Welcome back." marked="back." subtitle="Sign in once on this device and stay signed in here.">
      <ThemedText type="smallBold" nativeID="email-label">
        Email
      </ThemedText>
      <ThemedTextInput
        accessibilityLabelledBy="email-label"
        aria-label="Email"
        style={styles.field}
        value={email}
        onChangeText={setEmail}
        autoComplete="email"
        textContentType="username"
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
        editable={!pending}
      />

      <ThemedText type="smallBold" nativeID="password-label">
        Password
      </ThemedText>
      <ThemedTextInput
        ref={passwordRef}
        accessibilityLabelledBy="password-label"
        aria-label="Password"
        style={styles.field}
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        textContentType="password"
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={submit}
        editable={!pending}
      />

      {error ? (
        <ThemedText type="small" style={{ color: theme.danger }} role="alert">
          {error}
        </ThemedText>
      ) : null}

      <ActionButton label={pending ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={!canSubmit} />
    </GateScreen>
  );
}

const styles = StyleSheet.create({
  field: {
    marginBottom: Spacing.two,
  },
});
