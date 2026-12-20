// What send-reminders does, without I/O: build the notification payload and send it to each
// of an owner's devices, recording what happened to each (S-10). index.ts supplies the deps.
import { buildPush, pushResult, type PushOptions, type PushRequest, type Subscription, type VapidKey } from '../_shared/webpush.ts';

export type DeviceRow = Subscription & { id: string; label: string };
export type DeviceResult = { id: string; label: string; ok: boolean; status: number; gone: boolean };

export type SendDeps = {
  devices(owner: string): Promise<DeviceRow[]>;
  key(): Promise<VapidKey>;
  /** POSTs the request; the HTTP status, or 0 when the push service could not be reached. */
  post(request: PushRequest): Promise<number>;
  succeeded(id: string): Promise<void>;
  failed(id: string): Promise<void>;
  remove(id: string): Promise<void>;
};

/**
 * A Declarative Web Push message (WebKit, iOS 18.4+): Safari shows it even if the service
 * worker does not run; other browsers hand the same JSON to the worker, which shows it.
 * `navigate` must be an absolute https URL of the app.
 */
export type Notification = { title: string; body?: string; navigate: string; tag?: string };

export function declarative(n: Notification) {
  return { web_push: 8030, notification: { lang: 'en', dir: 'ltr', ...n } };
}

export function testNotification(appUrl: string): Notification {
  return { title: 'Kairos test', body: 'Reminders work on this device.', navigate: `${appUrl}/account`, tag: 'kairos-test' };
}

/** The app's address for links in notifications: KAIROS_APP_URL, else production. */
export function appUrlFrom(env: string | undefined): string {
  const url = (env ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url) ? url : 'https://kairos.konporeba.workers.dev';
}

/**
 * Sends one notification to every device of the owner. A device the push service says is gone
 * (404/410) is removed; any other failure is counted on the device and reported.
 */
export async function sendToOwner(deps: SendDeps, owner: string, n: Notification, options: PushOptions): Promise<DeviceResult[]> {
  const devices = await deps.devices(owner);
  if (devices.length === 0) return [];
  const key = await deps.key();
  const results: DeviceResult[] = [];
  for (const device of devices) {
    let status = 0;
    try {
      status = await deps.post(await buildPush(key, device, declarative(n), options));
    } catch {
      status = 0;
    }
    const result = pushResult(status);
    if (result.ok) await deps.succeeded(device.id);
    else if (result.gone) await deps.remove(device.id);
    else await deps.failed(device.id);
    results.push({ id: device.id, label: device.label, ...result });
  }
  return results;
}
