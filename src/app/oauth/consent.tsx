import { useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ActionButton } from '@/components/action-button';
import { GateScreen } from '@/components/gate-screen';
import { Icon, type IconName } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { answerConsent, type ConsentState, loadConsent, returnToTool, UNSAFE_REDIRECT } from '@/lib/oauth-consent';

/**
 * An AI tool asks to act for the owner (S-18, FR-008). Supabase Auth's OAuth server sends the
 * browser here; signed out, the root gate asks for sign-in first and then shows this same request.
 */
export default function OAuthConsentScreen() {
  const theme = useTheme();
  const { authorization_id: param } = useLocalSearchParams<{ authorization_id?: string }>();
  const authorizationId = typeof param === 'string' ? param : '';
  const [state, setState] = useState<ConsentState | null>(null);
  const [pending, setPending] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void loadConsent(authorizationId).then((next) => {
      if (!live) return;
      if (next.kind === 'redirect' && !returnToTool(next.url)) {
        setState({ kind: 'error', message: UNSAFE_REDIRECT });
        return;
      }
      setState(next);
    });
    return () => {
      live = false;
    };
  }, [authorizationId]);

  async function answer(allow: boolean) {
    if (pending) return;
    setPending(allow ? 'allow' : 'deny');
    setError(null);
    const result = await answerConsent(authorizationId, allow);
    if ('url' in result && returnToTool(result.url)) return;
    setError('url' in result ? UNSAFE_REDIRECT : result.message);
    setPending(null);
  }

  if (state === null) {
    return <GateScreen kicker="AI tools" title="Connect an AI tool." marked="AI tool." subtitle="Loading the request…" footer={null}>{null}</GateScreen>;
  }
  if (state.kind === 'redirect') {
    return <GateScreen kicker="AI tools" title="Connect an AI tool." marked="AI tool." subtitle="Already allowed. Returning to your AI tool…" footer={null}>{null}</GateScreen>;
  }
  if (state.kind === 'error') {
    return (
      <GateScreen kicker="AI tools" title="Connect an AI tool." marked="AI tool." subtitle="Something went wrong." footer={null}>
        <ThemedText type="small" role="alert" themeColor="danger">
          {state.message}
        </ThemedText>
      </GateScreen>
    );
  }

  const { request } = state;
  return (
    <GateScreen
      kicker="AI tools"
      title={`Allow ${request.clientName}?`}
      marked={request.clientName}
      subtitle={request.email ? `Signed in as ${request.email}` : 'Kairos'}
      footer={null}>
      <View style={styles.points}>
        <Point icon="list">
          {request.clientName} will be able to read your tasks, lists, tags, projects and day plan, and create, change,
          complete and delete tasks for you.
        </Point>
        <Point icon="link">
          Sends access to: <ThemedText type="smallBold">{request.redirectHost}</ThemedText>
        </Point>
        <Point icon="undo">Every change it makes is shown in AI activity under its name, and you can undo it.</Point>
        <Point icon="logout" muted>
          You can disconnect it at any time on Account.
          {request.clientUri ? ` It says it comes from ${request.clientUri}.` : ''}
        </Point>
      </View>

      {error ? (
        <ThemedText type="small" style={{ color: theme.danger }} role="alert">
          {error}
        </ThemedText>
      ) : null}

      <ActionButton label={pending === 'allow' ? 'Allowing…' : 'Allow'} onPress={() => void answer(true)} disabled={pending !== null} />
      <ActionButton
        label={pending === 'deny' ? 'Denying…' : 'Deny'}
        variant="secondary"
        onPress={() => void answer(false)}
        disabled={pending !== null}
      />
    </GateScreen>
  );
}

/** One line of what the tool may do, with its icon. */
function Point({ icon, muted = false, children }: { icon: IconName; muted?: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.point}>
      <View style={[styles.pointIcon, { backgroundColor: muted ? theme.backgroundSelected : theme.accentSoft }]}>
        <Icon name={icon} size={14} color={muted ? 'textSecondary' : 'accent'} />
      </View>
      <ThemedText type="small" themeColor={muted ? 'textSecondary' : 'text'} style={styles.pointText}>
        {children}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  point: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  pointIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointText: {
    flex: 1,
    paddingTop: 3,
  },
  points: {
    gap: Spacing.three,
    marginBottom: Spacing.two,
  },
});
