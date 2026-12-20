// Web Push on this device (S-10): whether notifications can work here, turning them on from
// the owner's tap, and re-saving the subscription when the browser replaced it (iOS can).
// The device remembers the endpoint it saved: a device removed from the list (here or on
// another device) is not added back on the next open.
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
const KEY_CHECKED = 'kairos-vapid-public-key-at';
const SAVED_ENDPOINT = 'kairos-push-endpoint';
const KEY_CHECK_MS = 24 * 60 * 60 * 1000;

function readLocal(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}

function writeLocal(name: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch {
    // storage blocked: worked out again next time
  }
}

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
  return readLocal(KEY_CACHE);
}

/**
 * The server's public key, fetched ahead of the tap so the tap does no network wait first.
 * Asked at most once a day (it changes only when the owner rotates the key pair).
 */
async function publicKey(force = false): Promise<string | null> {
  const checked = Number(readLocal(KEY_CHECKED) ?? 0);
  if (!force && cachedKey() && Date.now() - checked < KEY_CHECK_MS) return cachedKey();
  const fresh = await fetchPublicKey();
  if (fresh) {
    writeLocal(KEY_CACHE, fresh);
    writeLocal(KEY_CHECKED, String(Date.now()));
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
  const ok = await saveSubscription({
    endpoint: json.endpoint,
    p256dh,
    auth,
    label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints ?? 0),
  });
  if (ok) writeLocal(SAVED_ENDPOINT, json.endpoint);
  return ok;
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
  const key = cachedKey() ?? (await publicKey(true));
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

/** Stops reminders on this device: the browser drops its subscription (Remove on this device). */
export async function turnOffPush(): Promise<void> {
  try {
    const reg = supported() ? await registration() : null;
    const sub = await reg?.pushManager.getSubscription();
    await sub?.unsubscribe();
  } catch {
    // the server row is removed anyway; a stale subscription gets no reminders
  }
  writeLocal(SAVED_ENDPOINT, null);
}

/**
 * On app open: re-saves this device's subscription when the browser replaced it, or subscribes
 * again when the server's key changed (no tap needed once permission is granted). A subscription
 * this device already saved is not saved again, so a device removed from the list stays removed.
 * Prefetches the public key (at most daily) so a later tap does not wait on the network.
 */
export async function refreshPushSubscription(): Promise<void> {
  try {
    if (!supported() || Notification.permission === 'denied') return;
    const key = await publicKey();
    if (Notification.permission !== 'granted') return;
    const reg = await registration();
    let sub = (await reg?.pushManager.getSubscription()) ?? null;
    if (!reg || !sub) return;
    const saved = readLocal(SAVED_ENDPOINT);
    if (key && !sameKey(sub, key)) {
      await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
    } else if (saved === sub.endpoint) {
      return;
    }
    await save(sub);
  } catch {
    // Never break the app over reminders; the device list shows the state.
  }
}
