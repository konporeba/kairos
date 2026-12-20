// Web Push on this device (S-10): whether notifications can work here, turning them on from
// the owner's tap, and re-saving the subscription each time the app opens (iOS can drop it).
//
// Rules from the platforms:
// - permission is asked only from a tap, and Notification.requestPermission() is the first
//   thing that tap does (iOS and Firefox refuse requests that are not tied to a gesture);
// - on iPhone and iPad, push exists only in the Home Screen app;
// - the service worker is registered only in production builds (service-worker.web.ts), so
//   push cannot be turned on in `npm run web`.
import { deviceLabel, isAppleMobile } from '@/lib/device-label';
import { fetchPublicKey, saveSubscription } from '@/lib/reminder-api';

import type { PushState, TurnOnResult } from './push';

export type { PushState, TurnOnResult } from './push';

const KEY_CACHE = 'kairos-vapid-public-key';

function supported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

function appleMobile(): boolean {
  return typeof navigator !== 'undefined' && isAppleMobile(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

function cachedKey(): string | null {
  try {
    return localStorage.getItem(KEY_CACHE);
  } catch {
    return null;
  }
}

/** Fetches the server's public key ahead of the tap, so the tap does no network wait first. */
async function publicKey(): Promise<string | null> {
  const fresh = await fetchPublicKey();
  if (fresh) {
    try {
      localStorage.setItem(KEY_CACHE, fresh);
    } catch {
      // storage blocked: the key is fetched again next time
    }
    return fresh;
  }
  return cachedKey();
}

function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function sameKey(sub: PushSubscription, key: string): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return true; // the browser does not tell; assume it matches
  const a = new Uint8Array(current);
  const b = toBytes(key);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function save(sub: PushSubscription): Promise<boolean> {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return false;
  return saveSubscription({
    endpoint: json.endpoint,
    p256dh,
    auth,
    label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints ?? 0),
  });
}

export async function pushState(): Promise<PushState> {
  if (typeof window === 'undefined') return 'unsupported';
  if (appleMobile() && !standalone()) return 'needs-install';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await registration();
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Call this directly from the button's press handler (see the rules above). */
export async function turnOnPush(): Promise<TurnOnResult> {
  if (!supported()) return { ok: false, reason: "This browser can't show notifications." };
  // First, while the tap still counts as a gesture.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      reason: permission === 'denied' ? 'Notifications are blocked — allow them for Kairos in Settings.' : 'Notifications were not allowed.',
    };
  }
  const reg = await registration();
  if (!reg) return { ok: false, reason: 'Reminders work in the installed app, not in this preview.' };
  const key = cachedKey() ?? (await publicKey());
  if (!key) return { ok: false, reason: "Couldn't reach Kairos to set up reminders. Try again when you're online." };
  try {
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
    if (!(await save(sub))) return { ok: false, reason: "Notifications are on, but Kairos couldn't save this device. Try again." };
    return { ok: true };
  } catch {
    return { ok: false, reason: "This browser couldn't turn on notifications. Try again." };
  }
}

export async function currentEndpoint(): Promise<string | null> {
  if (!supported()) return null;
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  return sub?.endpoint ?? null;
}

/**
 * Re-saves this device's subscription (each app open). If the server's key changed, the
 * device subscribes again with the new key; that needs no tap once permission is granted.
 * Prefetches the public key so a later tap does not wait on the network.
 */
export async function refreshPushSubscription(): Promise<void> {
  try {
    if (!supported()) return;
    const key = await publicKey();
    if (Notification.permission !== 'granted') return;
    const reg = await registration();
    let sub = (await reg?.pushManager.getSubscription()) ?? null;
    if (!reg || !sub) return;
    if (key && !sameKey(sub, key)) {
      await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
    }
    await save(sub);
  } catch {
    // Never break the app over reminders; the device list shows the state.
  }
}
