import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function load(url?: string, key?: string) {
  vi.resetModules();
  if (url !== undefined) vi.stubGlobal('__SUPABASE_URL__', url);
  if (key !== undefined) vi.stubGlobal('__SUPABASE_PUBLISHABLE_KEY__', key);
  return import('../../../src/auth/config');
}

describe('isAuthConfigured', () => {
  it('false when the build defines are absent or empty (the site must still build and load)', async () => {
    expect((await load()).isAuthConfigured()).toBe(false);
    expect((await load('', '')).isAuthConfigured()).toBe(false);
    expect((await load('https://a.supabase.co', '')).isAuthConfigured()).toBe(false);
    expect((await load('', 'sb_publishable_x')).isAuthConfigured()).toBe(false);
  });

  it('false for a URL that is not http(s)', async () => {
    expect((await load('not a url', 'k')).isAuthConfigured()).toBe(false);
    expect((await load('javascript:alert(1)', 'k')).isAuthConfigured()).toBe(false);
  });

  it('true with both values', async () => {
    const m = await load('https://a.supabase.co', 'sb_publishable_x');
    expect(m.SUPABASE_URL).toBe('https://a.supabase.co');
    expect(m.isAuthConfigured()).toBe(true);
  });
});
