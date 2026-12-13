// Face ID / Touch ID unlock for the web app via a WebAuthn platform credential.
// Device-local convenience lock: nothing is sent to the server (RLS is the security
// boundary). Only the credential id and owner uid are stored. Credentials are bound to
// this exact domain (rp.id = location.hostname): a new domain needs re-enrolment.
import { type Enrollment, parseEnrollment } from '@/lib/lock-policy';

export type VerifyResult = 'ok' | 'failed' | 'missing';

const STORAGE_KEY = 'kairos.deviceUnlock';

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function randomChallenge(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** True when this browser has a user-verifying platform authenticator (Face ID / Touch ID). */
export async function isSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !window.isSecureContext) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export function getEnrollment(ownerId: string): Enrollment | null {
  return parseEnrollment(storage()?.getItem(STORAGE_KEY) ?? null, ownerId);
}

export function clearEnrollment(): void {
  storage()?.removeItem(STORAGE_KEY);
}

/**
 * Registers a Face ID credential for this device. Must be called from a tap (WebAuthn
 * needs a user gesture). Resolves false if the owner cancels or the device refuses.
 */
export async function enroll(ownerId: string, email: string): Promise<boolean> {
  try {
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: randomChallenge(),
        rp: { name: 'Kairos' },
        user: { id: new TextEncoder().encode(ownerId), name: email, displayName: email },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'discouraged',
        },
        attestation: 'none',
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    if (!credential) return false;
    const record: Enrollment = {
      ownerId,
      credentialId: toBase64Url(credential.rawId),
      createdAt: new Date().toISOString(),
    };
    storage()?.setItem(STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * Asks for Face ID (iOS falls back to the device passcode). Must be called from a tap.
 * 'failed' covers cancel, failure and a credential that no longer exists on the device.
 */
export async function verify(ownerId: string): Promise<VerifyResult> {
  const enrollment = getEnrollment(ownerId);
  if (!enrollment) return 'missing';
  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: randomChallenge(),
        allowCredentials: [{ type: 'public-key', id: fromBase64Url(enrollment.credentialId) }],
        userVerification: 'required',
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    if (!assertion || toBase64Url(assertion.rawId) !== enrollment.credentialId) return 'failed';
    return 'ok';
  } catch {
    return 'failed';
  }
}
