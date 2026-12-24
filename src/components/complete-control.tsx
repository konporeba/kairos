import { useState } from 'react';
import { View } from 'react-native';

import { choiceStyles } from '@/components/choice';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/button';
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
          <Button label="Complete" icon="check" size="sm" variant="primary" onPress={() => void run(onComplete)} />
          <Button label="Cancel" size="sm" variant="ghost" onPress={() => setAsking(false)} />
        </View>
      ) : (
        <View style={choiceStyles.choices}>
          {children}
          <Button
            label={completed ? 'Reopen' : `Complete ${kind}`}
            icon={completed ? 'undo' : 'checkCircle'}
            size="sm"
            variant={completed ? 'secondary' : 'soft'}
            onPress={() => (completed ? void run(onReopen) : question ? setAsking(true) : void run(onComplete))}
          />
        </View>
      )}
      {failed ? (
        <ThemedText type="small" role="alert" style={{ color: theme.danger }}>
          {"Couldn't save on this device. Try again."}
        </ThemedText>
      ) : null}
    </>
  );
}
