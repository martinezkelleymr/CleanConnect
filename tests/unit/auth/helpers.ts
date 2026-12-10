import { vi } from 'vitest';

/** Shared mutable state behind the mocked ./client and ./config modules. */
export const h: { configured: boolean; client: FakeClient | null } = { configured: true, client: null };

export interface ApiError {
  name: string;
  message: string;
  code?: string;
  status?: number;
}

export function authError(code: string | undefined, status: number, name = 'AuthApiError'): ApiError {
  return { name, message: `raw server text for ${code ?? 'unknown'}`, code, status };
}

const none = { data: {}, error: null };

export function makeClient() {
  const profileRow: { current: { data: unknown; error: unknown } } = {
    current: { data: { role: 'user', display_name: null, locale: 'en' }, error: null },
  };
  const updateResult: { current: { data: unknown; error: unknown } } = { current: { data: [{ id: 'u1' }], error: null } };
  const profileQuery = {
    select: vi.fn(() => profileQuery),
    eq: vi.fn(() => profileQuery),
    maybeSingle: vi.fn(async () => profileRow.current),
    update: vi.fn(() => ({ eq: vi.fn(() => ({ select: vi.fn(async () => updateResult.current) })) })),
  };
  const client = {
    auth: {
      signUp: vi.fn(async (_a: unknown) => ({ data: { user: {}, session: null }, error: null as unknown })),
      signInWithPassword: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
      signOut: vi.fn(async (_a?: unknown) => ({ error: null as unknown })),
      resetPasswordForEmail: vi.fn(async (_e: string, _o?: unknown) => ({ ...none, error: null as unknown })),
      resend: vi.fn(async (_a: unknown) => ({ ...none, error: null as unknown })),
      verifyOtp: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
      signInWithOAuth: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
      getSession: vi.fn(async () => ({
        data: { session: { user: { id: 'u1', email: 'a@b.co' } } as unknown },
        error: null,
      })),
      exchangeCodeForSession: vi.fn(async (_c: string) => ({
        data: { session: {}, user: {}, redirectType: null as string | null },
        error: null as unknown,
      })),
      updateUser: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
      onAuthStateChange: vi.fn((_cb: (e: string, s: unknown) => void) => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
      mfa: {
        getAuthenticatorAssuranceLevel: vi.fn(async () => ({
          data: { currentLevel: 'aal1', nextLevel: 'aal1' } as { currentLevel: string | null; nextLevel: string | null },
          error: null as unknown,
        })),
        listFactors: vi.fn(async () => ({
          data: { all: [] as unknown[], totp: [] as unknown[] },
          error: null as unknown,
        })),
        enroll: vi.fn(async (_a: unknown) => ({
          data: {
            id: 'f-new',
            type: 'totp',
            totp: {
              qr_code: 'data:image/svg+xml;utf-8,<svg/>',
              secret: 'JBSWY3DPEHPK3PXP',
              uri: 'otpauth://totp/CleanConnect:a@b.co?secret=JBSWY3DPEHPK3PXP&issuer=CleanConnect',
            },
          } as unknown,
          error: null as unknown,
        })),
        unenroll: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
        challenge: vi.fn(async (_a: unknown) => ({ data: { id: 'ch1' }, error: null as unknown })),
        verify: vi.fn(async (_a: unknown) => ({ data: {}, error: null as unknown })),
      },
    },
    from: vi.fn(() => profileQuery),
  };
  return Object.assign(client, { profileRow, updateResult, profileQuery });
}

export type FakeClient = ReturnType<typeof makeClient>;

export const verifiedTotp = { id: 'f1', factor_type: 'totp', status: 'verified' };

/** Make the fake profile read return this role. */
export function setRole(c: FakeClient, role: string): void {
  c.profileRow.current = { data: { role, display_name: 'Ana', locale: 'es' }, error: null };
}

export function setUrl(pathAndQuery: string): void {
  window.history.replaceState(null, '', pathAndQuery);
}

export function reset(): FakeClient {
  h.configured = true;
  h.client = makeClient();
  sessionStorage.clear();
  setUrl('/');
  return h.client;
}
