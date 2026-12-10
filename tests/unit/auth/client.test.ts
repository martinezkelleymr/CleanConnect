import { beforeEach, describe, expect, it, vi } from 'vitest';

const createClient = vi.hoisted(() => vi.fn(() => ({ marker: 'client' })));
vi.mock('@supabase/supabase-js', () => ({ createClient }));

const cfg = vi.hoisted(() => ({ configured: true }));
vi.mock('../../../src/auth/config', () => ({
  SUPABASE_URL: 'https://abc.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  isAuthConfigured: () => cfg.configured,
}));

beforeEach(() => {
  createClient.mockClear();
  vi.resetModules();
});

describe('getSupabase', () => {
  it('is null when not configured, and creates nothing', async () => {
    cfg.configured = false;
    const { getSupabase } = await import('../../../src/auth/client');
    expect(getSupabase()).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });

  it('creates one PKCE client with the publishable key and no URL session detection', async () => {
    cfg.configured = true;
    const { getSupabase } = await import('../../../src/auth/client');
    const a = getSupabase();
    const b = getSupabase();
    expect(a).toBe(b);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith('https://abc.supabase.co', 'sb_publishable_test', {
      auth: { flowType: 'pkce', detectSessionInUrl: false },
    });
  });
});
