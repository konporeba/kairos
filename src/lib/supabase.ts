// Native client (iOS/Android). Follows the Expo SDK 58 Supabase guide:
// the session persists in expo-sqlite's localStorage, and token refresh runs
// only while the app is in the foreground.
import 'expo-sqlite/localStorage/install';

import { createClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';

import { supabaseEnv } from '@/lib/supabase-env';

const { url, anonKey } = supabaseEnv();

export const supabase = createClient(url, anonKey, {
  auth: {
    storage: localStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

AppState.addEventListener('change', (state) => {
  if (state === 'active') {
    supabase.auth.startAutoRefresh();
  } else {
    supabase.auth.stopAutoRefresh();
  }
});
