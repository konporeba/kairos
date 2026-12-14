import type { Session } from '@supabase/supabase-js';
import { type ComponentRef, createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';

import { EnrollUnlock } from '@/components/enroll-unlock';
import { LockScreen } from '@/components/lock-screen';
import { ThemedView } from '@/components/themed-view';
import { clearEnrollment, getEnrollment, isSupported } from '@/lib/device-unlock';
import { type DeviceEnv, isLockableDevice, shouldLockOnLaunch, shouldLockOnResume } from '@/lib/lock-policy';
import { onSignOut } from '@/lib/session';

// Signing out (this device or everywhere) forgets this device's Face ID enrolment.
onSignOut(clearEnrollment);

type Phase = 'checking' | 'enroll' | 'locked' | 'unlocked';

type LockGateValue = { locked: boolean; canLock: boolean; lockNow: () => void; turnOff: () => void };

const LockGateContext = createContext<LockGateValue>({
  locked: false,
  canLock: false,
  lockNow: () => {},
  turnOff: () => {},
});

/**
 * `canLock` is true on an iPhone/iPad with Face ID enrolled; `lockNow` locks immediately;
 * `turnOff` forgets this device's Face ID enrolment (re-offered on the next launch).
 */
export function useLockGate(): LockGateValue {
  return useContext(LockGateContext);
}

function currentDeviceEnv(): DeviceEnv {
  const nav = globalThis.navigator as (Navigator & { maxTouchPoints?: number }) | undefined;
  return { os: Platform.OS, userAgent: nav?.userAgent, maxTouchPoints: nav?.maxTouchPoints };
}

/**
 * Device-local Face ID lock on iPhone/iPad, composed from the pure lock policy and the
 * platform adapter. Desktop never locks. `launchedSignedIn` is false when the owner just
 * signed in with their password, so they are not asked for Face ID straight after.
 */
export function LockGate({
  session,
  launchedSignedIn,
  children,
}: {
  session: Session;
  launchedSignedIn: boolean;
  children: ReactNode;
}) {
  const ownerId = session.user.id;
  const email = session.user.email ?? '';
  const [lockable] = useState(() => isLockableDevice(currentDeviceEnv()));
  const [phase, setPhase] = useState<Phase>(lockable ? 'checking' : 'unlocked');
  const [supported, setSupported] = useState(false);
  const [enrolled, setEnrolled] = useState(() => getEnrollment(ownerId) !== null);

  // Launch: decide between enrolment, lock and app once support is known.
  useEffect(() => {
    if (!lockable) return;
    let active = true;
    isSupported().then((ok) => {
      if (!active) return;
      setSupported(ok);
      const hasEnrollment = getEnrollment(ownerId) !== null;
      setEnrolled(hasEnrollment);
      if (!ok) setPhase('unlocked');
      else if (!hasEnrollment) setPhase('enroll');
      else if (launchedSignedIn && shouldLockOnLaunch({ lockable, enrolled: hasEnrollment })) setPhase('locked');
      else setPhase('unlocked');
    });
    return () => {
      active = false;
    };
    // Runs once per mounted owner; launchedSignedIn only matters at launch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockable, ownerId]);

  // Resume: lock when the app was hidden for more than 5 minutes.
  const hiddenAt = useRef<number | null>(null);
  const canLock = lockable && supported && enrolled;
  const canLockRef = useRef(false);
  useEffect(() => {
    canLockRef.current = canLock;
  }, [canLock]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        hiddenAt.current ??= Date.now();
        return;
      }
      const lock = shouldLockOnResume({
        lockable: canLockRef.current,
        enrolled: getEnrollment(ownerId) !== null,
        hiddenAt: hiddenAt.current,
        now: Date.now(),
      });
      hiddenAt.current = null;
      if (lock) setPhase((current) => (current === 'unlocked' ? 'locked' : current));
    });
    return () => subscription.remove();
  }, [ownerId]);

  // Web: make the hidden app inert so focused inputs blur and keyboard focus can't reach it.
  const appRef = useRef<ComponentRef<typeof View>>(null);
  const isLocked = phase === 'locked';
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = appRef.current as unknown as { inert?: boolean } | null;
    if (node) node.inert = isLocked;
  }, [isLocked]);

  const lockNow = useCallback(() => {
    if (canLock) setPhase('locked');
  }, [canLock]);

  const turnOff = useCallback(() => {
    clearEnrollment();
    setEnrolled(false);
  }, []);

  const value: LockGateValue = { locked: phase === 'locked', canLock, lockNow, turnOff };

  let content: ReactNode;
  if (phase === 'checking') {
    content = <ThemedView style={{ flex: 1 }} />;
  } else if (phase === 'enroll') {
    content = (
      <EnrollUnlock
        ownerId={ownerId}
        email={email}
        onDone={(ok) => {
          setEnrolled(ok);
          setPhase('unlocked');
        }}
      />
    );
  } else {
    // The app stays mounted while locked so drafts and navigation survive a lock
    // (PRD: a capture is never silently lost). The lock covers it; the app underneath
    // is hidden from view, touch, screen readers and (on web) focus.
    const locked = phase === 'locked';
    content = (
      <View style={styles.fill}>
        <View
          ref={appRef}
          style={[styles.fill, locked && styles.hidden]}
          pointerEvents={locked ? 'none' : 'auto'}
          aria-hidden={locked}
          importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}>
          {children}
        </View>
        {locked ? (
          <View style={StyleSheet.absoluteFill}>
            <LockScreen
              ownerId={ownerId}
              email={email}
              onUnlocked={() => {
                setEnrolled(getEnrollment(ownerId) !== null);
                setPhase('unlocked');
              }}
            />
          </View>
        ) : null}
      </View>
    );
  }

  return <LockGateContext.Provider value={value}>{content}</LockGateContext.Provider>;
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  hidden: {
    opacity: 0,
  },
});
