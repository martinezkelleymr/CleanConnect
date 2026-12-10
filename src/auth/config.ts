// Browser configuration for Supabase Auth.
// The two values are inlined by the build (vite.config.ts `define`, the 4-name allow-list in docs/03 §3).
// They are the project URL and the PUBLISHABLE key. No secret key exists anywhere (D6).
// A module-scoped declare is used so the typeof guards also work where the build define is absent (unit tests).
declare const __SUPABASE_URL__: string;
declare const __SUPABASE_PUBLISHABLE_KEY__: string;

export const SUPABASE_URL: string = typeof __SUPABASE_URL__ !== 'undefined' ? __SUPABASE_URL__ : '';
export const SUPABASE_PUBLISHABLE_KEY: string =
  typeof __SUPABASE_PUBLISHABLE_KEY__ !== 'undefined' ? __SUPABASE_PUBLISHABLE_KEY__ : '';

/** True only when both values are set and the URL is a valid http(s) URL. */
export function isAuthConfigured(): boolean {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) return false;
  try {
    const u = new URL(SUPABASE_URL);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}
