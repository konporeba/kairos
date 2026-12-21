// Online calls behind the reminder device list (S-10): the VAPID public key, saving this
// device's push subscription, listing and removing devices, and sending a test. Not part of
// offline sync — a subscription belongs to one device and is only useful online.
import { supabase } from '@/lib/supabase';

const TIMEOUT_MS = 15_000;

export type ReminderDevice = {
  id: string;
  label: string;
  endpoint: string;
  createdAt: string;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  failureCount: number;
};

export type TestResult = { id: string; label: string; ok: boolean; status: number; gone: boolean; reason?: string };

/** The server's VAPID public key (base64url), or null when offline or not configured. */
export async function fetchPublicKey(): Promise<string | null> {
  try {
    const { data, error } = await supabase.functions.invoke<{ publicKey?: string }>('send-reminders', {
      body: { publicKey: true },
      timeout: TIMEOUT_MS,
    });
    return error || typeof data?.publicKey !== 'string' ? null : data.publicKey;
  } catch {
    return null;
  }
}

export async function saveSubscription(sub: { endpoint: string; p256dh: string; auth: string; label: string }): Promise<boolean> {
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: sub.endpoint,
    p_p256dh: sub.p256dh,
    p_auth: sub.auth,
    p_label: sub.label,
  });
  return !error;
}

export async function listDevices(): Promise<ReminderDevice[] | null> {
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('id, label, endpoint, created_at, last_success_at, last_failure_at, failure_count')
    .order('created_at');
  if (error) return null;
  return (data ?? []).map((r) => ({
    id: r.id as string,
    label: r.label as string,
    endpoint: r.endpoint as string,
    createdAt: r.created_at as string,
    lastSuccessAt: (r.last_success_at as string | null) ?? null,
    lastFailureAt: (r.last_failure_at as string | null) ?? null,
    failureCount: Number(r.failure_count ?? 0),
  }));
}

export async function removeDevice(id: string): Promise<boolean> {
  const { error } = await supabase.from('push_subscriptions').delete().eq('id', id);
  return !error;
}

/** Sends "Kairos test" to every device; null when the server could not be reached. */
export async function sendTest(): Promise<TestResult[] | null> {
  try {
    const { data, error } = await supabase.functions.invoke<{ devices?: TestResult[] }>('send-reminders', {
      body: { test: true },
      timeout: TIMEOUT_MS,
    });
    return error || !Array.isArray(data?.devices) ? null : data.devices;
  } catch {
    return null;
  }
}
