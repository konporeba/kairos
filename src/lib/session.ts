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
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setState((current) =>
        current.loading ? { session: data.session, loading: false, launchedSignedIn: data.session !== null } : current,
      );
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

export type SignInResult = { ok: true } | { ok: false; message: string };

const WRONG_CREDENTIALS = 'Email or password is incorrect';
const OFFLINE = "Can't reach Kairos. Check your connection and try again.";

async function passwordSignIn(email: string, password: string): Promise<SignInResult> {
  try {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (!error) return { ok: true };
    // Network/server trouble gets its own message; everything else stays generic.
    if (error.name === 'AuthRetryableFetchError' || error.status === 0) {
      return { ok: false, message: OFFLINE };
    }
    return { ok: false, message: WRONG_CREDENTIALS };
  } catch {
    return { ok: false, message: OFFLINE };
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
  const { data } = await supabase.auth.getSession();
  const email = data.session?.user.email;
  if (!email) return { ok: false, message: WRONG_CREDENTIALS };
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
