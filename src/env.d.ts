// The build inlines exactly these four browser values (vite.config.ts `define`).
// Each is a JSON string; it is '' when the variable is not set for the build context.
// Adding a name here is a change to the build allow-list (docs/03 §3): it needs an Argus review.
declare const __SUPABASE_URL__: string;
declare const __SUPABASE_PUBLISHABLE_KEY__: string;
declare const __STRIPE_PUBLISHABLE_KEY__: string;
declare const __VAPID_PUBLIC_KEY__: string;
