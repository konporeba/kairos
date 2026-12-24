import { useState } from 'react';

import { ActionButton } from '@/components/action-button';
import { GateScreen } from '@/components/gate-screen';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { enroll } from '@/lib/device-unlock';

/**
 * Offered right after sign-in on iPhone/iPad. Skipping keeps the app open and the
 * offer returns on the next launch; the owner is never locked out by enrolment.
 */
export function EnrollUnlock({
  ownerId,
  email,
  onDone,
}: {
  ownerId: string;
  email: string;
  onDone: (enrolled: boolean) => void;
}) {
  const theme = useTheme();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function turnOn() {
    setPending(true);
    setFailed(false);
    const ok = await enroll(ownerId, email);
    setPending(false);
    if (ok) onDone(true);
    else setFailed(true);
  }

  return (
    <GateScreen
      title="Lock Kairos with Face ID."
      marked="Face ID."
      footer={null}
      subtitle="On this device, Kairos locks when you open it and after 5 minutes away. Face ID unlocks it; your passcode works too.">
      {failed ? (
        <ThemedText type="small" style={{ color: theme.danger }} role="alert">
          Face ID wasn&apos;t set up. Try again, or skip for now.
        </ThemedText>
      ) : null}
      <ActionButton label={pending ? 'Waiting for Face ID…' : 'Turn on Face ID'} onPress={turnOn} disabled={pending} />
      <ActionButton label="Not now" variant="secondary" onPress={() => onDone(false)} disabled={pending} />
    </GateScreen>
  );
}
