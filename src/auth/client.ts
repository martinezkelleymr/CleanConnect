import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, isAuthConfigured } from './config';

let client: SupabaseClient | null = null;

/**
 * The ONLY createClient call in the browser code (D6: publishable key only).
 * PKCE, and detectSessionInUrl false: /auth/callback and /auth/reset exchange the single-use code themselves.
 * Returns null when Supabase is not configured, so every flow can answer "not available yet".
 */
export function getSupabase(): SupabaseClient | null {
  if (!isAuthConfigured()) return null;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { flowType: 'pkce', detectSessionInUrl: false },
    });
  }
  return client;
}
