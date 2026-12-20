// Native builds have no Web Push; the web implementation lives in push.web.ts (S-10).
// Native notifications come with the deferred iOS build.

export type PushState = 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on';
export type TurnOnResult = { ok: true } | { ok: false; reason: string };

export async function pushState(): Promise<PushState> {
  return 'unsupported';
}

export async function turnOnPush(): Promise<TurnOnResult> {
  return { ok: false, reason: "This device can't show notifications." };
}

/** The endpoint of this device's subscription, if any (to mark it in the device list). */
export async function currentEndpoint(): Promise<string | null> {
  return null;
}

export async function refreshPushSubscription(): Promise<void> {}

export async function turnOffPush(): Promise<void> {}
