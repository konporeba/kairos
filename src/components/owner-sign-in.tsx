import { type ComponentRef, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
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

  const inputStyle = [
    styles.input,
    { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
  ];

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ThemedView style={styles.header}>
          <ThemedText type="subtitle">Kairos</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Sign in once on this device.
          </ThemedText>
        </ThemedView>

        <ThemedView style={styles.form}>
          <ThemedText type="smallBold" nativeID="email-label">
            Email
          </ThemedText>
          <TextInput
            accessibilityLabelledBy="email-label"
            aria-label="Email"
            style={inputStyle}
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
          <TextInput
            ref={passwordRef}
            accessibilityLabelledBy="password-label"
            aria-label="Password"
            style={inputStyle}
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
            <ThemedText type="small" style={{ color: theme.accent }} role="alert">
              {error}
            </ThemedText>
          ) : null}

          <Pressable
            role="button"
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            onPress={submit}
            style={[styles.button, { backgroundColor: theme.accent, opacity: canSubmit ? 1 : 0.5 }]}>
            <ThemedText type="smallBold" style={styles.buttonText}>
              {pending ? 'Signing in…' : 'Sign in'}
            </ThemedText>
          </Pressable>
        </ThemedView>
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
    maxWidth: 420,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.six,
    gap: Spacing.four,
  },
  header: {
    gap: Spacing.one,
  },
  form: {
    gap: Spacing.two,
  },
  input: {
    fontSize: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderRadius: Spacing.two,
    borderWidth: 1,
    marginBottom: Spacing.two,
  },
  button: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderRadius: Spacing.two,
    marginTop: Spacing.two,
  },
  buttonText: {
    color: '#FFFFFF',
  },
});
