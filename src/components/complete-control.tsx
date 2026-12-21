import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { Choice, choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

/**
 * "Complete project" / "Complete goal", or Reopen once completed. Completing asks first when
 * `question` says what is still open. `children` are links shown beside it.
 */
export function CompleteControl({
  kind,
  completed,
  question,
  onComplete,
  onReopen,
  children,
}: {
  kind: 'project' | 'goal';
  completed: boolean;
  question: string | null;
  onComplete: () => Promise<void>;
  onReopen: () => Promise<void>;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(action: () => Promise<void>) {
    setAsking(false);
    try {
      await action();
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      {asking && question ? (
        <View style={choiceStyles.choices}>
          <ThemedText type="small">{question}</ThemedText>
          <Choice label="Complete" selected onPress={() => void run(onComplete)} />
          <Choice label="Cancel" selected={false} onPress={() => setAsking(false)} />
        </View>
      ) : (
        <View style={choiceStyles.choices}>
          {children}
          <Pressable
            role="button"
            hitSlop={8}
            onPress={() => (completed ? void run(onReopen) : question ? setAsking(true) : void run(onComplete))}>
            <ThemedText type="small" style={{ color: theme.accent }}>
              {completed ? 'Reopen' : `Complete ${kind}`}
            </ThemedText>
          </Pressable>
        </View>
      )}
      {failed ? (
        <ThemedText type="small" role="alert" style={{ color: theme.accent }}>
          {"Couldn't save on this device. Try again."}
        </ThemedText>
      ) : null}
    </>
  );
}
