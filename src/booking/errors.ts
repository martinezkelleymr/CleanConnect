// Error words of the marketplace RPCs (ADR 0003 section 12.3). Pure: no DOM, no network.
// The server raises stable words. This module finds the word in message / details / hint BEFORE it looks at any
// SQLSTATE or HTTP status, because several words share a code (reapply_too_soon is 42501 like forbidden;
// availability_overlap is 22023 like every invalid_input).

export const ERROR_WORDS = [
  'pro_unavailable', 'outside_job_window', 'reapply_too_soon', 'open_booking_limit', 'rate_limited',
  'availability_overlap', 'availability_limit', 'service_zips', 'slot_unavailable', 'fee_applies',
  'assignment_limit', 'invalid_transition', 'payment_required', 'not_authenticated', 'not_found', 'forbidden', 'invalid_input',
] as const;

export type ErrorWord = (typeof ERROR_WORDS)[number] | 'duplicate' | 'network' | 'unknown';

interface ErrorLike { message?: unknown; details?: unknown; hint?: unknown; code?: unknown; status?: unknown; name?: unknown }

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
// A word counts only as a whole token: "not_found" must not match inside "route_not_found_x".
const WORD_RES = ERROR_WORDS.map((w) => [w, new RegExp(`(^|[^a-z_])${w}($|[^a-z_])`)] as const);

export function errorWord(e: unknown): ErrorWord {
  const err = (e ?? {}) as ErrorLike;
  const haystack = [text(err.message), text(err.details), text(err.hint)].join(' ').toLowerCase();
  for (const [w, re] of WORD_RES) if (re.test(haystack)) return w;

  const code = text(err.code);
  const status = typeof err.status === 'number' ? err.status : 0;
  if (code === '28000' || code === 'PGRST301' || status === 401) return 'not_authenticated';
  if (code === '42501' || status === 403) return 'forbidden';
  if (code === 'P0002' || code === 'PGRST116') return 'not_found';
  if (code === '55000') return 'invalid_transition';
  if (code === '22023' || code === '23514') return 'invalid_input';
  if (code === '23505') return 'duplicate';
  if (status === 429) return 'rate_limited';
  if (!code && (/failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(haystack) || text(err.name) === 'TypeError')) {
    return 'network';
  }
  return 'unknown';
}

export type ErrorContext = 'book' | 'assign' | 'cancel' | 'job' | 'hours' | 'profile' | 'apply' | 'status' | 'generic';

// Same wording as pros.error.rateLimited (Wren's catalog has one sentence for every page).
export const RATE_LIMITED_KEY = 'book.error.rateLimited';

export const ASSIGN_LIMIT_KEY = 'bookings.error.assignmentLimit';

const TABLE: Record<ErrorContext, Partial<Record<ErrorWord, string>> & { default: string }> = {
  book: {
    open_booking_limit: 'book.error.openLimitMax',
    slot_unavailable: 'book.error.slot',
    pro_unavailable: 'bookings.error.proUnavailable',
    invalid_input: 'book.error.invalid',
    network: 'book.error.network',
    default: 'book.error.generic',
  },
  assign: {
    pro_unavailable: 'bookings.error.proUnavailable',
    assignment_limit: ASSIGN_LIMIT_KEY, // a customer may assign a pro at most 5 times per booking: point to Any available pro
    invalid_transition: 'bookings.error.changed',
    not_found: 'bookings.error.changed',
    network: 'book.error.network',
    default: 'book.error.generic',
  },
  cancel: {
    fee_applies: 'bookings.error.feeApplies',
    invalid_transition: 'bookings.error.cannotCancel',
    network: 'book.error.network',
    default: 'book.error.generic',
  },
  job: {
    invalid_transition: 'pro.err.changed',
    not_found: 'pro.err.gone',
    forbidden: 'pro.err.forbidden',
    payment_required: 'pro.err.payment',
    pro_unavailable: 'pro.error.acceptUnavailable', // accept_job with payments on and no payout setup
    outside_job_window: 'pro.err.window',
    network: 'pro.err.offline',
    default: 'pro.err.changed',
  },
  hours: {
    availability_overlap: 'avail.error.overlap',
    availability_limit: 'avail.error.limit',
    network: 'pro.err.offline',
    default: 'avail.error.save',
  },
  profile: {
    invalid_input: 'pro.error.publicNameReserved', // the reserved-name refusal comes back as invalid_input on the name field
    service_zips: 'pro.profile.error.zip',
    network: 'pro.err.offline',
    default: 'pro.profile.error',
  },
  apply: {
    reapply_too_soon: 'apply.error.reapply',
    duplicate: 'apply.error.duplicate',
    network: 'apply.error.offline',
    default: 'apply.error.generic',
  },
  status: { network: 'pro.err.offline', default: 'pro.accepting.error' },
  generic: { network: 'book.error.network', default: 'book.error.generic' },
};

/** The catalog key for a word in a context. Words every context shares come first. */
export function messageKeyFor(ctx: ErrorContext, word: ErrorWord): string {
  if (word === 'not_authenticated') return 'auth.error.sessionEnded';
  if (word === 'rate_limited') return RATE_LIMITED_KEY;
  const row = TABLE[ctx];
  return row[word] ?? row.default;
}

/** Customer-side cap: 3 while payments are on, 10 while they are off (D11). */
export const openRequestCap = (paymentsEnabled: boolean): number => (paymentsEnabled ? 3 : 10);
