// Web client (the Home Screen app ships first). The session persists in the
// browser's localStorage, so the owner signs in once per device.
import { createClient } from '@supabase/supabase-js';

import { supabaseEnv } from '@/lib/supabase-env';

const { url, anonKey } = supabaseEnv();

export const supabase = createClient(url, anonKey, {
  auth: {
    storage: typeof window === 'undefined' ? undefined : window.localStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
