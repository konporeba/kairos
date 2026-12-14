import type { Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';

import { supabase } from '@/lib/supabase';

type OwnerSessionState = {
  session: Session | null;
  loading: boolean;
  /** Whether a stored session existed at launch (false when the owner signs in during this run). */
  launchedSignedIn: boolean;
};

/** Session for the root gate. Reads the locally stored session; never waits on the network. */
export function useOwnerSession(): OwnerSessionState {
  const [state, setState] = useState<OwnerSessionState>({ session: null, loading: true, launchedSignedIn: false });

  useEffect(() => {
    let active = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        setState((current) =>
          current.loading ? { session: data.session, loading: false, launchedSignedIn: data.session !== null } : current,
        );
      })
      .catch(() => {
        // Unreadable storage: show sign-in rather than an endless blank screen.
        if (active) setState((current) => (current.loading ? { ...current, loading: false } : current));
      });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      setState((current) => ({
        session: next,
        loading: false,
        launchedSignedIn: current.loading ? next !== null : current.launchedSignedIn,
      }));
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  return state;
}

export type SignInFailure = 'credentials' | 'offline' | 'rate_limited' | 'server';

/** `message` is the default text; screens may choose their own wording by `reason`. */
export type SignInResult = { ok: true } | { ok: false; reason: SignInFailure; message: string };

const FAILURE_MESSAGES: Record<SignInFailure, string> = {
  credentials: 'Email or password is incorrect',
  offline: "Can't reach Kairos. Check your connection and try again.",
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  server: 'Kairos is having trouble signing in. Try again in a moment.',
};

function failure(reason: SignInFailure): SignInResult {
  return { ok: false, reason, message: FAILURE_MESSAGES[reason] };
}

async function passwordSignIn(email: string, password: string): Promise<SignInResult> {
  try {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (!error) return { ok: true };
    // Only a rejected email/password gets the generic credentials message.
    if (error.status === 429) return failure('rate_limited');
    if (error.status !== undefined && error.status >= 500) return failure('server');
    if (error.name === 'AuthRetryableFetchError' || !error.status) return failure('offline');
    return failure('credentials');
  } catch {
    return failure('offline');
  }
}

export function signInOwner(email: string, password: string): Promise<SignInResult> {
  return passwordSignIn(email, password);
}

/**
 * Re-proves ownership with the password without signing out: signing in again as the
 * current account mints a fresh session in place. Used by the lock screen fallback.
 */
export async function reproveOwner(password: string): Promise<SignInResult> {
  let email: string | undefined;
  try {
    const { data } = await supabase.auth.getSession();
    email = data.session?.user.email;
  } catch {
    return failure('offline');
  }
  if (!email) return failure('credentials');
  return passwordSignIn(email, password);
}

// Device-local state (e.g. the Face ID enrolment) registers cleanup to run on sign-out.
const signOutCleanups = new Set<() => void | Promise<void>>();

export function onSignOut(cleanup: () => void | Promise<void>): () => void {
  signOutCleanups.add(cleanup);
  return () => signOutCleanups.delete(cleanup);
}

async function runSignOutCleanups() {
  await Promise.allSettled([...signOutCleanups].map((cleanup) => cleanup()));
}

// Also clean up when the session ends for another reason, e.g. "Sign out everywhere" on
// another device revokes this one. Cleanups are device-local (no Supabase calls), so
// running them inside the auth callback is safe.
supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') void runSignOutCleanups();
});

/** Ends the session on this device only. */
export async function signOutThisDevice(): Promise<void> {
  await runSignOutCleanups();
  await supabase.auth.signOut({ scope: 'local' });
}

/**
 * Revokes every session of the owner (all devices), including this one. Resolves to
 * false when the server could not be reached: this device is still signed out, but
 * other devices are not.
 */
export async function signOutEverywhere(): Promise<boolean> {
  await runSignOutCleanups();
  const { error } = await supabase.auth.signOut({ scope: 'global' });
  if (!error) return true;
  await supabase.auth.signOut({ scope: 'local' });
  return false;
}
