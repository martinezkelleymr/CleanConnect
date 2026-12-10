// Shared HTTP helpers for every Netlify Function (docs/03 §4, error envelope).
// Owner: netlify-engineer (Nell). Used by the guard (Vera), the console (Linus) and the webhooks (Penny).
//
// Rules this file enforces:
//   - Every error is { "error": "<code>" } with the right status. A code is a short snake_case word.
//   - Upstream text (Stripe, Anthropic, GitHub, Supabase messages) is never returned or logged.
//   - Every response is Cache-Control: no-store and carries an x-request-id.
//   - Bodies are capped before they are read or parsed.
//
// This module imports nothing from Netlify, so unit tests import it directly.

const CODE_PATTERN = /^[a-z][a-z_]{1,39}$/;
const REQUEST_ID_HEADER = 'x-request-id';

/** Extra body fields that are our own safe values (e.g. the console's commit_sha). Never upstream text. */
export type SafeData = Readonly<Record<string, string | number | boolean | null>>;

/** An error that maps to one HTTP response. The message is the code only, never upstream text. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Optional safe fields added next to `error` in the body (docs/03 §4: commit_sha, commit_url, status). */
  readonly data: SafeData | undefined;

  constructor(status: number, code: string, headers: Record<string, string> = {}, data?: Record<string, string | number | boolean | null>) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new TypeError('HttpError: status must be a 4xx or 5xx integer');
    }
    if (!CODE_PATTERN.test(code)) {
      throw new TypeError('HttpError: code must be a lowercase snake_case word');
    }
    super(code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = Object.freeze({ ...headers });
    this.data = data ? Object.freeze({ ...data }) : undefined;
  }
}

/** Shorthand used by handlers: throw httpError(403, 'forbidden'). */
export function httpError(status: number, code: string, headers?: Record<string, string>): HttpError {
  return new HttpError(status, code, headers);
}

/** 401 with the Bearer challenge (docs/03 §4). */
export function unauthorized(code: 'no_token' | 'invalid_token' | 'console_session_required'): HttpError {
  return new HttpError(401, code, { 'WWW-Authenticate': 'Bearer' });
}

/**
 * Turns a failed guard result (guard.ts GuardFailure: { ok: false, status, code }) into an HttpError.
 * 401 carries the Bearer challenge. This module does not import guard.ts, so the dependency stays one way.
 */
export function guardError(failure: { status: number; code: string }): HttpError {
  const headers: Record<string, string> = failure.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {};
  return new HttpError(failure.status, failure.code, headers);
}

/** Retry-After header for 429 and 503 responses. Always at least one second. */
export function retryAfter(seconds: number): Record<string, string> {
  return { 'Retry-After': String(Math.max(1, Math.ceil(seconds))) };
}

/** A new request id. Generated here: a client-supplied id is never trusted or logged. */
export function newRequestId(): string {
  return crypto.randomUUID();
}

/** JSON response with the safe defaults: no caching, no-store, and the request id. */
export function jsonResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string>; requestId?: string } = {},
): Response {
  const headers = new Headers(options.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set(REQUEST_ID_HEADER, options.requestId ?? newRequestId());
  return new Response(JSON.stringify(body), { status: options.status ?? 200, headers });
}

/** The error envelope: { "error": "<code>" }. */
export function errorResponse(
  status: number,
  code: string,
  options: { headers?: Record<string, string>; requestId?: string } = {},
): Response {
  return jsonResponse({ error: code }, { status, headers: options.headers, requestId: options.requestId });
}

/**
 * Maps any thrown value to one response. HttpError keeps its status, code and headers.
 * Anything else becomes 500 internal. Only the error's class name is logged, with the
 * request id, so no message, stack or upstream text reaches the logs.
 */
export function toResponse(err: unknown, requestId: string = newRequestId()): Response {
  if (err instanceof HttpError) {
    if (err.data) {
      // `error` is written last so a data field can never replace the code.
      return jsonResponse({ ...err.data, error: err.code }, { status: err.status, headers: err.headers, requestId });
    }
    return errorResponse(err.status, err.code, { headers: err.headers, requestId });
  }
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(`request ${requestId}: internal error (${kind})`);
  return errorResponse(500, 'internal', { requestId });
}

/**
 * Wraps a handler so that every throw becomes the safe envelope and every response gets a
 * request id. Use it as the default export's wrapper: export default withErrors(async (req) => ...).
 */
export function withErrors<Args extends unknown[]>(
  handler: (req: Request, ...rest: Args) => Response | Promise<Response>,
): (req: Request, ...rest: Args) => Promise<Response> {
  return async (req: Request, ...rest: Args): Promise<Response> => {
    const requestId = newRequestId();
    try {
      const res = await handler(req, ...rest);
      const headers = new Headers(res.headers);
      if (!headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, requestId);
      if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    } catch (err) {
      return toResponse(err, requestId);
    }
  };
}

/** Throws 405 method_not_allowed (with Allow) unless the request uses the expected method. */
export function requireMethod(req: Request, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'): void {
  if (req.method !== method) {
    throw new HttpError(405, 'method_not_allowed', { Allow: method });
  }
}

/**
 * Reads the body as bytes and refuses anything over maxBytes (413 payload_too_large).
 * The Content-Length header is checked first, then the stream is counted, because a header can lie.
 * Stripe's webhook calls this before any HMAC or parsing work (ADR 0002).
 */
export async function readBodyBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new TypeError('readBodyBytes: maxBytes must be a positive integer');
  }
  const declared = req.headers.get('content-length');
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isSafeInteger(n) || n < 0) throw httpError(400, 'invalid_input');
    if (n > maxBytes) throw httpError(413, 'payload_too_large');
  }
  if (req.body === null) return new Uint8Array(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw httpError(413, 'payload_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Reads a JSON body, capped at maxBytes (default 16 KB). Returns the parsed value as unknown:
 * the caller must validate it with a schema before use. A missing or non-JSON body is 400 invalid_input.
 */
export async function readJsonBody(req: Request, maxBytes = 16_384): Promise<unknown> {
  const type = req.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) throw httpError(400, 'invalid_input');
  const bytes = await readBodyBytes(req, maxBytes);
  if (bytes.byteLength === 0) throw httpError(400, 'invalid_input');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw httpError(400, 'invalid_input');
  }
}

/**
 * Origin and Sec-Fetch-Site check for unsafe methods (docs/06 §11.1, 04 §3.2).
 * GET, HEAD and OPTIONS pass. For POST, PUT, PATCH and DELETE:
 *   - Origin must be present and equal expectedOrigin (else 403 csrf_failed);
 *   - Sec-Fetch-Site, when present, must be same-origin (else 403 csrf_failed).
 * expectedOrigin is a full origin such as https://example.netlify.app (no path). Callers take it from
 * the Netlify URL variable for the context they serve. An invalid expectedOrigin is a config bug (500).
 */
export function assertSameOrigin(req: Request, expectedOrigin: string): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;

  const expected = new URL(expectedOrigin);
  if (expected.origin !== expectedOrigin) {
    throw new TypeError('assertSameOrigin: expectedOrigin must be a bare origin');
  }
  const origin = req.headers.get('origin');
  if (origin === null || origin !== expected.origin) {
    throw httpError(403, 'csrf_failed');
  }
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') {
    throw httpError(403, 'csrf_failed');
  }
}
