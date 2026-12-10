// Playwright fixtures for tests that need a signed-in (or signed-out) user without a real Supabase project.
//
//   import { test, expect } from './fixtures';        // from tests/e2e/*.spec.ts
//   test('super_admin at aal1 is sent to the authenticator step', async ({ page, supabase }) => {
//     const sb = await supabase('super_admin_aal1');   // BEFORE page.goto
//     await page.goto('/auth/mfa/');
//     expect(sb.unmocked).toEqual([]);
//   });
//
// Personas: anon, customer (role user), pro, host, super_admin_aal1, super_admin_aal2. The app under test must be built with
// TEST_SUPABASE_URL and TEST_PUBLISHABLE_KEY (see session.ts); the default Playwright build blanks Supabase.
import { test as base, expect, type Page } from '@playwright/test';
import { installSupabaseMock, type SupabaseMock, type SupabaseMockOptions } from './supabase-mock';
import type { Persona, PersonaName } from './session';

export type SupabaseFixture = (who: PersonaName | Persona, options?: SupabaseMockOptions) => Promise<SupabaseMock>;

export const test = base.extend<{ supabase: SupabaseFixture }>({
  supabase: async ({ page }, use) => {
    await use((who, options) => installSupabaseMock(page, who, options));
  },
});

/** The same install for a test that manages its own page or context. */
export const mockSupabase = (page: Page, who: PersonaName | Persona, options?: SupabaseMockOptions) => installSupabaseMock(page, who, options);

export { expect };
export * from './session';
export type { SupabaseMock, SupabaseMockOptions, MockCall } from './supabase-mock';
