// Mocked Supabase for Playwright: a session in localStorage plus page.route mocks for /auth/v1/* and /rest/v1/*.
// Builds on the approach in tests/e2e/helpers.ts (init scripts seeded once per tab, network mocked at the page).
//
// Use it BEFORE page.goto():
//   const sb = await supabase('super_admin_aal1');          // fixture from ./index
//   await page.goto('/auth/mfa/');
// Requirements for the page under test: the app must be BUILT with SUPABASE_URL = TEST_SUPABASE_URL and
// SUPABASE_PUBLISHABLE_KEY = TEST_PUBLISHABLE_KEY (the default test build blanks them, so the app then shows
// "not available yet"). Never point a test at a real project: any other *.supabase.co host is aborted here.
//
// Not covered (honest limits): Realtime websockets and Storage are not mocked (Storage answers 404 and is recorded).

import type { BrowserContext, Page, Route } from '@playwright/test';
import {
  FIXTURE_PASSWORD, FIXTURE_TOTP_CODE, TEST_SUPABASE_URL, buildSession, factors, persona, storageEntry, userObject,
  type Aal, type Persona, type PersonaName, type Role,
} from './session';

export interface MockCall { method: string; path: string; query: string; status: number; body: unknown; hasBearer: boolean }

export interface SupabaseMockOptions {
  /** Replace or extend the persona's fields (role, factor state, locale, ...). */
  override?: Partial<Persona>;
  /** Rows per table for /rest/v1/<table> GET. A function receives the URL search params. Default: []. profiles is built-in. */
  tables?: Record<string, unknown[] | ((q: URLSearchParams) => unknown[])>;
  /** Handlers for /rest/v1/rpc/<name>: the JSON result, or { status, body }. */
  rpc?: Record<string, unknown | ((args: unknown) => unknown | { status: number; body: unknown })>;
  /** Password the mocked /token?grant_type=password accepts. */
  password?: string;
  /** Artificial latency on every mocked answer, in ms (slow-network cases). */
  delayMs?: number;
}

export interface SupabaseMock {
  persona: Persona;
  /** Every call the page made to the mocked origin, in order. */
  calls: MockCall[];
  /** Calls the mock had no handler for (a 404 was returned). A test can assert this stays empty. */
  unmocked: MockCall[];
  /** Requests to any other supabase host: aborted. */
  blockedHosts: string[];
  /** Change what the database says for the current user (role changed mid-session). */
  setRole(role: Role | null): void;
  /** The next call matching this regexp on the path answers with the given status and body (once, or `times`). */
  failNext(match: RegExp, status: number, body?: unknown, times?: number): void;
  /** The session is revoked server-side: /user answers 403 session_not_found, /token refresh fails. */
  revokeSession(): void;
  /** Make the refresh grant fail (an expired refresh token). */
  breakRefresh(): void;
  /** Current state of the mocked session. */
  state(): { aal: Aal | null; signedOut: boolean; revoked: boolean; role: Role | null };
}

const CORS = (origin: string | undefined, reqHeaders?: string) => ({
  'access-control-allow-origin': origin ?? '*',
  'access-control-allow-headers': reqHeaders ?? 'authorization, apikey, content-type, x-client-info, x-supabase-api-version, prefer, accept-profile, content-profile, range, accept',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-expose-headers': 'content-range, x-total-count',
  vary: 'origin',
});

const authError = (status: number, error_code: string, msg: string) => ({ status, body: { code: status, error_code, msg } });

export async function installSupabaseMock(target: Page | BrowserContext, who: PersonaName | Persona, options: SupabaseMockOptions = {}): Promise<SupabaseMock> {
  const p: Persona = typeof who === 'string' ? persona(who, options.override) : { ...who, ...options.override };
  const password = options.password ?? FIXTURE_PASSWORD;
  const calls: MockCall[] = [];
  const unmocked: MockCall[] = [];
  const blockedHosts: string[] = [];
  const faults: Array<{ match: RegExp; status: number; body: unknown; left: number }> = [];
  let role: Role | null = p.role;
  let aal: Aal | null = p.aal;
  let signedOut = false;
  let revoked = false;
  let refreshBroken = false;
  let sessionP: Persona = p;

  const current = (): Persona => ({ ...sessionP, role, aal: aal ?? 'aal1' });
  const origin = new URL(TEST_SUPABASE_URL).origin;

  // Seed localStorage once per tab (a reload keeps what the app did, e.g. after sign-out).
  const entry = storageEntry(p);
  if (entry) {
    await target.addInitScript(([key, value]) => {
      try {
        if (!sessionStorage.getItem('cc.test.sessionSeeded')) {
          localStorage.setItem(key, value);
          sessionStorage.setItem('cc.test.sessionSeeded', '1');
        }
      } catch { /* ignore */ }
    }, [entry.key, entry.value] as [string, string]);
  }

  const fulfill = async (route: Route, status: number, body: unknown, extra: Record<string, string> = {}) => {
    const req = route.request();
    if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
    await route.fulfill({
      status,
      headers: { ...CORS(req.headers()['origin']), 'content-type': 'application/json', ...extra },
      body: status === 204 ? '' : JSON.stringify(body),
    });
  };

  const record = (route: Route, status: number, isUnmocked = false) => {
    const req = route.request();
    const u = new URL(req.url());
    let body: unknown = null;
    try { body = req.postDataJSON(); } catch { body = req.postData(); }
    const c: MockCall = { method: req.method(), path: u.pathname, query: u.search, status, body, hasBearer: /^Bearer\s+\S+/.test(req.headers()['authorization'] ?? '') };
    calls.push(c);
    if (isUnmocked) unmocked.push(c);
  };

  const answer = async (route: Route, status: number, body: unknown, extra?: Record<string, string>, isUnmocked = false) => {
    record(route, status, isUnmocked);
    await fulfill(route, status, body, extra);
  };

  // 1) Any other Supabase host is aborted (registered first = lowest priority).
  await target.route(/^https?:\/\/[^/]*\.supabase\.(co|in)\//, async (route) => {
    const u = new URL(route.request().url());
    if (u.origin === origin) return route.fallback();
    blockedHosts.push(u.host);
    return route.abort('blockedbyclient');
  });

  // 2) The mocked project.
  await target.route(new RegExp('^' + origin.replace(/[.]/g, '\\.') + '/'), async (route) => {
    const req = route.request();
    const method = req.method();
    const u = new URL(req.url());
    const path = u.pathname;
    const bearer = /^Bearer\s+(\S+)$/.exec(req.headers()['authorization'] ?? '')?.[1] ?? null;

    if (method === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: CORS(req.headers()['origin'], req.headers()['access-control-request-headers']) });
    }
    const f = faults.find((x) => x.left > 0 && x.match.test(path));
    if (f) { f.left -= 1; return answer(route, f.status, f.body); }

    // ---------- Auth ----------
    if (path.startsWith('/auth/v1/')) {
      const sub = path.slice('/auth/v1'.length);
      const loggedIn = !!p.id && !signedOut;

      if (sub === '/user' && method === 'GET') {
        if (!bearer) return answer(route, 401, authError(401, 'no_authorization', 'This endpoint requires a Bearer token').body);
        if (!loggedIn) return answer(route, 401, authError(401, 'bad_jwt', 'invalid JWT: unable to parse or verify signature').body);
        if (revoked) return answer(route, 403, authError(403, 'session_not_found', 'Session from session_id claim in JWT does not exist').body);
        return answer(route, 200, userObject(current()));
      }
      if (sub === '/user' && method === 'PUT') {
        if (!bearer || !loggedIn) return answer(route, 401, authError(401, 'no_authorization', 'Missing session').body);
        return answer(route, 200, userObject(current()));
      }
      if (sub === '/token' && method === 'POST') {
        const grant = u.searchParams.get('grant_type');
        const body = (req.postDataJSON?.() ?? {}) as Record<string, unknown>;
        if (grant === 'refresh_token') {
          if (revoked || refreshBroken || !p.id || signedOut) return answer(route, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
          return answer(route, 200, buildSession(current()));
        }
        if (grant === 'password') {
          const email = String(body.email ?? '');
          if (body.password !== password) return answer(route, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
          if (!p.id) sessionP = persona('customer');
          signedOut = false; revoked = false;
          aal = 'aal1'; // a new password sign-in is always aal1 (a new session, back at aal1)
          void email;
          return answer(route, 200, buildSession({ ...current(), aal: 'aal1' }));
        }
        return answer(route, 400, { code: 400, error_code: 'validation_failed', msg: 'unsupported grant_type' });
      }
      if (sub === '/logout' && method === 'POST') {
        signedOut = true;
        return answer(route, 204, null);
      }
      if (sub === '/signup' && method === 'POST') {
        const b = (req.postDataJSON?.() ?? {}) as { email?: string };
        // Confirmation on: a user with no session, the same answer for an existing address.
        return answer(route, 200, { id: '00000000-0000-4000-8000-0000000000d1', aud: 'authenticated', role: '', email: b.email ?? null, phone: '', confirmation_sent_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(), is_anonymous: false });
      }
      if ((sub === '/recover' || sub === '/resend' || sub === '/otp') && method === 'POST') return answer(route, 200, {});
      if (sub === '/verify' && method === 'POST') {
        const b = (req.postDataJSON?.() ?? {}) as { token?: string };
        if (b.token === 'expired') return answer(route, 403, authError(403, 'otp_expired', 'Email link is invalid or has expired').body);
        return answer(route, 200, buildSession(current().id ? current() : persona('customer')));
      }
      if (sub === '/factors' && method === 'POST') {
        if (!bearer || !loggedIn) return answer(route, 401, authError(401, 'no_authorization', 'Missing session').body);
        return answer(route, 200, {
          id: '00000000-0000-4000-8000-00000000fac8', type: 'totp', friendly_name: 'Fixture authenticator',
          totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>', secret: 'JBSWY3DPEHPK3PXP', uri: `otpauth://totp/CleanConnect:${p.email}?secret=JBSWY3DPEHPK3PXP&issuer=CleanConnect` },
        });
      }
      let m = /^\/factors\/([^/]+)\/challenge$/.exec(sub);
      if (m && method === 'POST') {
        if (!bearer || !loggedIn) return answer(route, 401, authError(401, 'no_authorization', 'Missing session').body);
        return answer(route, 200, { id: '00000000-0000-4000-8000-0000000c4a11', type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
      }
      m = /^\/factors\/([^/]+)\/verify$/.exec(sub);
      if (m && method === 'POST') {
        const b = (req.postDataJSON?.() ?? {}) as { code?: string };
        if (!bearer || !loggedIn) return answer(route, 401, authError(401, 'no_authorization', 'Missing session').body);
        if (b.code !== FIXTURE_TOTP_CODE) return answer(route, 400, { code: 400, error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
        aal = 'aal2';
        sessionP = { ...sessionP, factor: 'verified' };
        return answer(route, 200, buildSession({ ...current(), aal: 'aal2' }));
      }
      m = /^\/factors\/([^/]+)$/.exec(sub);
      if (m && method === 'DELETE') return answer(route, 200, { id: m[1] });
      return answer(route, 404, { code: 404, error_code: 'not_found', msg: `unmocked ${method} ${path}` }, undefined, true);
    }

    // ---------- PostgREST ----------
    if (path.startsWith('/rest/v1/')) {
      const rest = path.slice('/rest/v1/'.length);
      const wantsObject = /vnd\.pgrst\.object\+json/.test(req.headers()['accept'] ?? '');
      const respondRows = async (rows: unknown[]) => {
        if (wantsObject) {
          if (rows.length !== 1) return answer(route, 406, { code: 'PGRST116', details: `The result contains ${rows.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' });
          return answer(route, 200, rows[0]);
        }
        return answer(route, 200, rows, { 'content-range': rows.length ? `0-${rows.length - 1}/*` : '*/*' });
      };

      if (rest.startsWith('rpc/')) {
        const name = rest.slice(4);
        const h = options.rpc?.[name];
        if (h === undefined) return answer(route, 404, { code: 'PGRST202', details: null, hint: null, message: `Could not find the function public.${name}` }, undefined, true);
        const args = (() => { try { return req.postDataJSON(); } catch { return null; } })();
        const out = typeof h === 'function' ? (h as (a: unknown) => unknown)(args) : h;
        if (out && typeof out === 'object' && 'status' in (out as object) && 'body' in (out as object)) {
          const o = out as { status: number; body: unknown };
          return answer(route, o.status, o.body);
        }
        return answer(route, 200, out);
      }

      if (rest === 'profiles') {
        const idEq = u.searchParams.get('id')?.replace(/^eq\./, '') ?? null;
        const mine = !!p.id && !signedOut && bearer !== null;
        if (!mine) return answer(route, 401, { code: '42501', details: null, hint: null, message: 'permission denied for table profiles' });
        if (method === 'GET') {
          // RLS: only the caller's own row is visible.
          const rows = idEq === p.id && role ? [{ id: p.id, role, display_name: p.displayName, locale: p.locale, created_at: '2026-12-01T00:00:00Z' }] : [];
          const cols = (u.searchParams.get('select') ?? '*').split(',').map((s) => s.trim());
          const pick = (r: Record<string, unknown>) => (cols.includes('*') ? r : Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])));
          return respondRows(rows.map(pick));
        }
        if (method === 'PATCH') {
          const b = (req.postDataJSON?.() ?? {}) as Record<string, unknown>;
          // Column grants: only display_name and locale are writable (D7); anything else is 42501 like the real database.
          if (Object.keys(b).some((k) => k !== 'display_name' && k !== 'locale')) return answer(route, 403, { code: '42501', details: null, hint: null, message: 'permission denied for table profiles' });
          if (idEq !== p.id) return respondRows([]); // RLS: another user's row is 0 rows, HTTP 200 []
          return answer(route, 204, null);
        }
        return answer(route, 403, { code: '42501', details: null, hint: null, message: 'permission denied for table profiles' });
      }

      const t = options.tables?.[rest];
      if (t !== undefined && method === 'GET') return respondRows(typeof t === 'function' ? t(u.searchParams) : t);
      if (method === 'GET') return respondRows([]); // RLS answer for a table with no rows for this user
      return answer(route, 404, { code: 'PGRST205', details: null, hint: null, message: `Could not find the table 'public.${rest}'` }, undefined, true);
    }

    return answer(route, 404, { message: `unmocked ${method} ${path}` }, undefined, true);
  });

  return {
    persona: p,
    calls, unmocked, blockedHosts,
    setRole: (r) => { role = r; },
    failNext: (match, status, body = {}, times = 1) => { faults.push({ match, status, body, left: times }); },
    revokeSession: () => { revoked = true; },
    breakRefresh: () => { refreshBroken = true; },
    state: () => ({ aal, signedOut, revoked, role }),
  };
}

export { factors };
