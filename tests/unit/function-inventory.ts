// Allow-list of top-level files in netlify/functions/, mirroring docs/03-architecture.md section 4
// ("Function inventory") plus the console functions from docs/03 section 4 and docs/04.
// Adding a function means adding a row here AND a row in the docs/03 table (Argus finding #8).
// Only a documented exception may skip the guard, and it must say why.

export type InventoryEntry =
  | { file: string; route: string; kind: 'guarded'; console?: boolean; source: string }
  | { file: string; route: string; kind: 'exception'; reason: string; console?: boolean; source: string };

const DOC03 = 'docs/03-architecture.md section 4';

export const FUNCTION_INVENTORY: readonly InventoryEntry[] = [
  {
    file: 'quote.ts',
    route: 'POST /api/quote',
    kind: 'exception',
    reason: 'Public by spec (no sign-in); throttled by Blobs rate-limits per hashed IP',
    source: DOC03,
  },
  { file: 'bookings-create.ts', route: 'POST /api/bookings-create', kind: 'guarded', source: DOC03 },
  { file: 'bookings-cancel.ts', route: 'POST /api/bookings-cancel', kind: 'guarded', source: DOC03 },
  {
    file: 'stripe-webhook.ts',
    route: 'POST /api/stripe-webhook',
    kind: 'exception',
    reason: 'Stripe signature (constructEvent, 300 s) then the HMAC-checked apply_stripe_event RPC (D9, ADR 0002)',
    source: DOC03,
  },
  {
    file: 'stripe-webhook-connect.ts',
    route: 'POST /api/stripe-webhook-connect',
    kind: 'exception',
    reason: 'Same as stripe-webhook, Connect endpoint, account.updated only (D9, ADR 0002)',
    source: DOC03,
  },
  {
    file: 'keepalive.ts',
    route: 'scheduled @daily',
    kind: 'exception',
    reason: 'Scheduled, no user; calls public.keepalive() as anon',
    source: DOC03,
  },
  // Agent Console functions (Linus is building these; docs/03 section 4, docs/04). Guard is called through
  // a wrapper under _lib/console that itself imports ../guard, or directly.
  {
    file: 'agent-chat.ts',
    route: 'POST /api/agent-chat',
    kind: 'guarded',
    console: true,
    source: 'docs/03 section 4, docs/04 section 3 (console)',
  },
  {
    file: 'console.ts',
    route: '/api/console/:action[/:id]',
    kind: 'guarded',
    console: true,
    source: 'docs/03 section 4, docs/04 section 3 (console)',
  },
  {
    file: 'agent-job-background.ts',
    route: '(internal) background',
    kind: 'exception',
    console: true,
    reason: 'Signed trigger only console.ts can mint: HMAC(JOB_SIGNING_SECRET, jobId.ts), ts window, queued-only strong write',
    source: 'docs/03 section 4, docs/04 section 5 (console)',
  },
];

export const FUNCTION_FILE_EXTENSIONS = ['.ts', '.mts', '.js', '.mjs'] as const;
