// Pure builders for a mocked Supabase session (no Playwright import, so Vitest can test them too).
// supabase-js keeps the session in localStorage under `sb-<project ref>-auth-token` (JSON: access_token, refresh_token,
// expires_in, expires_at, token_type, user). The access token is a JWT; the client decodes its claims (aal, amr,
// session_id) but never verifies the signature, so a fixture token is built at run time with a fake signature.
// Nothing here is a real key. No JWT-shaped literal appears in this file: the scan (tests/secret-scan.mjs) stays clean.

export const TEST_REF = 'cctestref';
export const TEST_SUPABASE_URL = `https://${TEST_REF}.supabase.co`;
/** Not a real key; the shape `sb_publishable_...` is public by design and is not on the scan list. */
export const TEST_PUBLISHABLE_KEY = 'sb_publishable_' + 'cctestfixture00000000000000';
export const FIXTURE_PASSWORD = 'Fixture-Passw0rd-OK';
export const FIXTURE_TOTP_CODE = '123456';

export const storageKey = (ref: string = TEST_REF) => `sb-${ref}-auth-token`;

export type Role = 'user' | 'pro' | 'host' | 'super_admin';
export type Aal = 'aal1' | 'aal2';
export type PersonaName = 'anon' | 'customer' | 'pro' | 'host' | 'super_admin_aal1' | 'super_admin_aal2';
export type FactorState = 'verified' | 'unverified' | 'none';

export interface Persona {
  name: PersonaName;
  /** null for anon (no session at all). */
  id: string | null;
  email: string | null;
  /** profiles.role as the database would answer; null when there is no row. */
  role: Role | null;
  aal: Aal | null;
  /** The user's TOTP factor as `user.factors` reports it. */
  factor: FactorState;
  displayName: string | null;
  locale: 'en' | 'es';
}

const IDS: Record<Exclude<PersonaName, 'anon'>, string> = {
  customer: '00000000-0000-4000-8000-0000000000c1',
  pro: '00000000-0000-4000-8000-0000000000b1',
  host: '00000000-0000-4000-8000-0000000000a1',
  super_admin_aal1: '00000000-0000-4000-8000-0000000000f1',
  super_admin_aal2: '00000000-0000-4000-8000-0000000000f1',
};

export function persona(name: PersonaName, over: Partial<Persona> = {}): Persona {
  const base: Persona = name === 'anon'
    ? { name, id: null, email: null, role: null, aal: null, factor: 'none', displayName: null, locale: 'en' }
    : {
        name,
        id: IDS[name],
        email: `${name.replace(/_aal\d/, '')}@fixture.cleanconnect.test`,
        role: name === 'customer' ? 'user' : name.startsWith('super_admin') ? 'super_admin' : (name as Role),
        aal: name === 'super_admin_aal2' ? 'aal2' : 'aal1',
        factor: name.startsWith('super_admin') ? 'verified' : 'none',
        displayName: name === 'customer' ? 'Casey Customer' : name === 'pro' ? 'Pat Pro' : name === 'host' ? 'Harper Host' : 'Sam Admin',
        locale: 'en',
      };
  return { ...base, ...over };
}

export const PERSONAS: PersonaName[] = ['anon', 'customer', 'pro', 'host', 'super_admin_aal1', 'super_admin_aal2'];

const b64url = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export interface TokenOptions { now?: number; ttl?: number; ref?: string; sessionId?: string; aal?: Aal }

export function sessionIdFor(p: Persona) {
  return `00000000-0000-4000-8000-${(p.id ?? '0').slice(-4).padStart(4, '0')}5e55100a`.slice(0, 36);
}

/** A JWT-shaped access token with Supabase's claims. The signature is a placeholder: nothing in the app verifies it. */
export function accessToken(p: Persona, o: TokenOptions = {}): string {
  if (!p.id) throw new Error('anon has no access token');
  const now = o.now ?? Math.floor(Date.now() / 1000);
  const aal = o.aal ?? p.aal ?? 'aal1';
  const amr = aal === 'aal2'
    ? [{ method: 'totp', timestamp: now }, { method: 'password', timestamp: now - 30 }]
    : [{ method: 'password', timestamp: now }];
  const claims = {
    iss: `https://${o.ref ?? TEST_REF}.supabase.co/auth/v1`,
    aud: 'authenticated',
    sub: p.id,
    role: 'authenticated',
    email: p.email,
    phone: '',
    aal,
    amr,
    session_id: o.sessionId ?? sessionIdFor(p),
    is_anonymous: false,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    iat: now,
    exp: now + (o.ttl ?? 3600),
  };
  return [b64url({ alg: 'ES256', typ: 'JWT', kid: 'fixture-kid' }), b64url(claims), b64url('fixture-signature')].join('.');
}

export function decodeClaims(token: string): Record<string, any> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

export function factors(p: Persona) {
  if (p.factor === 'none') return [];
  return [{
    id: '00000000-0000-4000-8000-00000000fac7', friendly_name: 'Fixture authenticator', factor_type: 'totp',
    status: p.factor, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }];
}

/** The `user` object that GET /auth/v1/user and the session carry. */
export function userObject(p: Persona) {
  if (!p.id) throw new Error('anon has no user');
  return {
    id: p.id, aud: 'authenticated', role: 'authenticated', email: p.email,
    email_confirmed_at: '2026-12-01T00:00:00Z', phone: '', confirmed_at: '2026-12-01T00:00:00Z',
    last_sign_in_at: '2026-12-10T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { locale: p.locale },
    identities: [{ identity_id: p.id, id: p.id, user_id: p.id, provider: 'email', identity_data: { email: p.email, sub: p.id }, last_sign_in_at: '2026-12-10T00:00:00Z', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
    factors: factors(p),
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z', is_anonymous: false,
  };
}

/** What supabase-js stores in localStorage and what /token and /verify answer. */
export function buildSession(p: Persona, o: TokenOptions = {}) {
  const now = o.now ?? Math.floor(Date.now() / 1000);
  const ttl = o.ttl ?? 3600;
  return {
    access_token: accessToken(p, { ...o, now, ttl }),
    token_type: 'bearer',
    expires_in: ttl,
    expires_at: now + ttl,
    refresh_token: `fixture-refresh-${p.name}`,
    user: userObject(p),
  };
}

/** The exact (key, value) pair to put in localStorage; null for anon. */
export function storageEntry(p: Persona, o: TokenOptions = {}): { key: string; value: string } | null {
  if (!p.id) return null;
  return { key: storageKey(o.ref), value: JSON.stringify(buildSession(p, o)) };
}
