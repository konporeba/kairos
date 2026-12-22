import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Platform, Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { type AgentTool, disconnectAgentTool, listAgentTools, mcpUrl, toolStatus } from '@/lib/agent-tools';
import { copyText } from '@/lib/copy-text';

const DISCONNECT_PROMPT = 'It can no longer read or change your tasks. What it already changed stays, and can be undone in AI activity.';

function confirmDisconnect(name: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm?.(`Disconnect ${name}?\n\n${DISCONNECT_PROMPT}`) ?? false);
  return new Promise((resolve) =>
    Alert.alert(`Disconnect ${name}?`, DISCONNECT_PROMPT, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Disconnect', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

/**
 * Account's "Connected AI tools" (S-18, FR-008): the owner's AI tools allowed to act for them
 * through kairos-mcp, when each last called, and Disconnect. Re-read when the app comes back to
 * the foreground (e.g. after allowing a tool in the browser).
 */
export function ConnectedTools() {
  const theme = useTheme();
  const [tools, setTools] = useState<AgentTool[] | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    void listAgentTools().then(setTools);
  }, []);

  useEffect(() => {
    load();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => sub.remove();
  }, [load]);

  async function disconnect(tool: AgentTool) {
    if (!(await confirmDisconnect(tool.name))) return;
    setBusy(tool.clientId);
    setMessage(null);
    const ok = await disconnectAgentTool(tool.clientId);
    setBusy(null);
    setMessage(ok ? `${tool.name} is disconnected.` : `Couldn't disconnect ${tool.name}. Try again.`);
    load();
  }

  async function copyUrl() {
    setMessage((await copyText(mcpUrl())) ? 'Address copied.' : mcpUrl());
  }

  return (
    <ThemedView style={styles.section}>
      <ThemedText type="smallBold">Connected AI tools</ThemedText>
      <ThemedView type="backgroundElement" style={styles.card}>
        <ThemedText type="small" themeColor="textSecondary">
          Tools you allowed can read your tasks and create, change, complete and delete them. Every change shows in AI
          activity under the tool&apos;s name, with Undo.
        </ThemedText>
        {tools === undefined ? (
          <ThemedText type="small">Checking…</ThemedText>
        ) : tools === null ? (
          <ThemedText type="small">Couldn&apos;t load your AI tools right now.</ThemedText>
        ) : tools.length === 0 ? (
          <ThemedText type="small">No AI tools connected.</ThemedText>
        ) : (
          tools.map((tool) => (
            <ThemedView key={tool.clientId} type="backgroundElement" style={styles.row}>
              <ThemedView type="backgroundElement" style={styles.grow}>
                <ThemedText type="smallBold">{tool.name}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {toolStatus(tool)}
                </ThemedText>
              </ThemedView>
              <Pressable
                role="button"
                accessibilityLabel={`Disconnect ${tool.name}`}
                accessibilityState={{ disabled: busy !== null }}
                disabled={busy !== null}
                onPress={() => void disconnect(tool)}
                style={[styles.button, { backgroundColor: theme.background }]}>
                <ThemedText type="small">{busy === tool.clientId ? 'Disconnecting…' : 'Disconnect'}</ThemedText>
              </Pressable>
            </ThemedView>
          ))
        )}
        {message ? (
          <ThemedText type="small" role="status">
            {message}
          </ThemedText>
        ) : null}
        <Pressable role="button" onPress={() => void copyUrl()}>
          <ThemedText type="small">
            To connect a tool, add this MCP server address in it:{' '}
            <ThemedText type="small" style={{ color: theme.accent }}>
              Copy address
            </ThemedText>
          </ThemedText>
        </Pressable>
      </ThemedView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  card: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  grow: {
    flex: 1,
    gap: Spacing.half,
  },
  button: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.two,
  },
});
