// Native stub: native biometrics (expo-local-authentication) arrive with the deferred
// native build. Until then the native app reports the lock as unsupported and never locks.
import type { Enrollment } from '@/lib/lock-policy';

export type VerifyResult = 'ok' | 'failed' | 'missing';

export async function isSupported(): Promise<boolean> {
  return false;
}

export async function enroll(_ownerId: string, _email: string): Promise<boolean> {
  return false;
}

export async function verify(_ownerId: string): Promise<VerifyResult> {
  return 'missing';
}

export function getEnrollment(_ownerId: string): Enrollment | null {
  return null;
}

export function clearEnrollment(): void {}
