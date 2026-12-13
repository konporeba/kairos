/**
 * When Kairos locks (pure rules, unit-tested). The device lock is a convenience on top of
 * the signed-in session: iPhone/iPad only, after a fresh launch or more than 5 minutes away.
 */

/** Away time that locks the app; exactly 5:00 does not lock (strictly greater). */
export const LOCK_AFTER_MS = 5 * 60 * 1000;

export type DeviceEnv = {
  /** `Platform.OS` */
  os: string;
  /** `navigator.userAgent` (web only) */
  userAgent?: string;
  /** `navigator.maxTouchPoints` (web only) */
  maxTouchPoints?: number;
};

/** iPhone/iPad, including iPadOS Safari, which reports a Mac user agent but has touch. */
export function isLockableDevice(env: DeviceEnv): boolean {
  if (env.os === 'ios') return true;
  if (env.os !== 'web') return false;
  const ua = env.userAgent ?? '';
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && (env.maxTouchPoints ?? 0) > 1;
}

export function shouldLockOnLaunch(input: { lockable: boolean; enrolled: boolean }): boolean {
  return input.lockable && input.enrolled;
}

export function shouldLockOnResume(input: {
  lockable: boolean;
  enrolled: boolean;
  /** When the app was hidden (ms since epoch), or null if it never was. */
  hiddenAt: number | null;
  now: number;
}): boolean {
  if (!input.lockable || !input.enrolled || input.hiddenAt === null) return false;
  return input.now - input.hiddenAt > LOCK_AFTER_MS;
}

/** The device-local Face ID enrolment: only a credential id, bound to one owner. */
export type Enrollment = { ownerId: string; credentialId: string; createdAt: string };

/** Parses a stored enrolment; anything malformed or belonging to another owner is ignored. */
export function parseEnrollment(raw: string | null, ownerId: string): Enrollment | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Enrollment>;
    if (
      typeof value.ownerId !== 'string' ||
      typeof value.credentialId !== 'string' ||
      value.credentialId.length === 0 ||
      value.ownerId !== ownerId
    ) {
      return null;
    }
    return { ownerId: value.ownerId, credentialId: value.credentialId, createdAt: String(value.createdAt ?? '') };
  } catch {
    return null;
  }
}
