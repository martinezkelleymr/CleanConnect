// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs module
import { scanText } from '../secret-scan.mjs';
import * as S from '../e2e/fixtures/session';

describe('e2e fixture sessions (pure builders)', () => {
  it('storage key is sb-<ref>-auth-token', () => {
    expect(S.storageKey()).toBe('sb-cctestref-auth-token');
    expect(S.storageKey('abc')).toBe('sb-abc-auth-token');
  });
  it('anon has no session and no token', () => {
    const a = S.persona('anon');
    expect(S.storageEntry(a)).toBeNull();
    expect(() => S.accessToken(a)).toThrow();
  });
  it('the six personas map to the profiles.role the server would read', () => {
    expect(S.PERSONAS.map((n) => [n, S.persona(n).role, S.persona(n).aal])).toEqual([
      ['anon', null, null], ['customer', 'user', 'aal1'], ['pro', 'pro', 'aal1'], ['host', 'host', 'aal1'],
      ['super_admin_aal1', 'super_admin', 'aal1'], ['super_admin_aal2', 'super_admin', 'aal2'],
    ]);
  });
  it('the token carries aud, iss, a uuid sub, role authenticated, not anonymous', () => {
    const c = S.decodeClaims(S.accessToken(S.persona('pro'), { now: 1_800_000_000 }));
    expect(c).toMatchObject({ aud: 'authenticated', iss: 'https://cctestref.supabase.co/auth/v1', role: 'authenticated', is_anonymous: false, iat: 1_800_000_000, exp: 1_800_003_600 });
    expect(c.sub).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(c.session_id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('aal1 has a password amr only; aal2 has totp first (most recent first)', () => {
    const a1 = S.decodeClaims(S.accessToken(S.persona('super_admin_aal1')));
    const a2 = S.decodeClaims(S.accessToken(S.persona('super_admin_aal2')));
    expect(a1.aal).toBe('aal1');
    expect(a1.amr.map((m: any) => m.method)).toEqual(['password']);
    expect(a2.aal).toBe('aal2');
    expect(a2.amr.map((m: any) => m.method)).toEqual(['totp', 'password']);
  });
  it('super_admin personas have a verified TOTP factor; others have none; an override can change it', () => {
    expect(S.factors(S.persona('super_admin_aal2')).map((f) => [f.factor_type, f.status])).toEqual([['totp', 'verified']]);
    expect(S.factors(S.persona('customer'))).toEqual([]);
    expect(S.factors(S.persona('super_admin_aal1', { factor: 'unverified' }))[0].status).toBe('unverified');
    expect(S.factors(S.persona('super_admin_aal1', { factor: 'none' }))).toEqual([]);
  });
  it('aal1 and aal2 super_admin share one user id and one session id (a TOTP step upgrades the same session)', () => {
    const a1 = S.decodeClaims(S.accessToken(S.persona('super_admin_aal1')));
    const a2 = S.decodeClaims(S.accessToken(S.persona('super_admin_aal2')));
    expect(a1.sub).toBe(a2.sub);
    expect(a1.session_id).toBe(a2.session_id);
  });
  it('the stored value is the shape supabase-js reads', () => {
    const e = S.storageEntry(S.persona('customer'), { now: 1_800_000_000 })!;
    expect(e.key).toBe('sb-cctestref-auth-token');
    const v = JSON.parse(e.value);
    expect(Object.keys(v).sort()).toEqual(['access_token', 'expires_at', 'expires_in', 'refresh_token', 'token_type', 'user']);
    expect(v.expires_at).toBe(1_800_003_600);
    expect(v.user.id).toBe(S.persona('customer').id);
    expect(v.user.email).toMatch(/@fixture\.cleanconnect\.test$/);
  });
  it('fixture source files carry no secret shape; a generated token is JWT-shaped, so it is never written to disk', () => {
    for (const f of ['session.ts', 'supabase-mock.ts', 'index.ts', 'fixtures.spec.ts']) {
      const rel = `tests/e2e/fixtures/${f}`;
      if (!existsSync(join(process.cwd(), rel))) continue;
      expect(scanText(rel, readFileSync(join(process.cwd(), rel), 'utf8')), rel).toEqual([]);
    }
    expect(scanText('tests/e2e/fixtures/x.ts', S.TEST_PUBLISHABLE_KEY)).toEqual([]);
    // The runtime token is built in memory only: written to a file it WOULD fail the scan, which is the point.
    expect(scanText('tests/e2e/fixtures/x.json', S.storageEntry(S.persona('super_admin_aal2'))!.value).length).toBe(1);
  });
});
