/**
 * Public Supabase settings, bundled into the app by design (access is enforced by
 * row-level security). Secrets never use the EXPO_PUBLIC_ prefix.
 */
export function supabaseEnv(): { url: string; anonKey: string } {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      'Kairos: EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY must be set ' +
        '(copy .env.example to .env.local for local development).',
    );
  }
  return { url, anonKey };
}
