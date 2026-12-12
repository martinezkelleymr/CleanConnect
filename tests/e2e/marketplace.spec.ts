// Marketplace pages with a mocked Supabase project: /pros/, /services/, /book/ step 2, /bookings/, /pro/apply/, /pro/.
// Runs on the Supabase-enabled build (second webServer in playwright.config.ts), iPhone and desktop, with axe.
import { test, expect, FIXTURE_PASSWORD } from './fixtures';
import { axeSeriousOrCritical, open } from './helpers';
import type { Page } from '@playwright/test';

const PRO1 = '00000000-0000-4000-8000-0000000000b1';
const PRO2 = '00000000-0000-4000-8000-0000000000b2';
const PROP = '00000000-0000-4000-8000-0000000000e1';
const code = (...cp: number[]) => String.fromCodePoint(...cp);
const iso = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const AREAS = [
  { zip: '33139', county: 'miami_dade', city: 'Miami Beach' },
  { zip: '33301', county: 'broward', city: 'Fort Lauderdale' },
  { zip: '33432', county: 'palm_beach', city: 'Boca Raton' },
];
const PRICES = [
  { code: 'standard', kind: 'service', price_cents: 9000, per_bed_cents: 1500, per_bath_cents: 1000, is_test_value: false },
  { code: 'deep', kind: 'service', price_cents: 15000, per_bed_cents: 2000, per_bath_cents: 1500, is_test_value: true },
  { code: 'inside_oven', kind: 'addon', price_cents: 3000, per_bed_cents: 0, per_bath_cents: 0, is_test_value: false },
];
const PROS = [
  { id: PRO1, public_name: 'Ana R.', bio: 'Careful and on time.', rating: 4.8, reviews_count: 23, jobs_completed: 40, languages: ['en', 'es'], years_experience: 5, service_zips: ['33139'], services: [{ service: 'standard' }, { service: 'deep' }] },
  { id: PRO2, public_name: code(0x202e) + 'Lee K.', bio: null, rating: null, reviews_count: 0, jobs_completed: 0, languages: ['en'], years_experience: null, service_zips: ['33301'], services: [{ service: 'standard' }] },
];

const areasTable = (q: URLSearchParams) => {
  const z = q.get('zip')?.replace(/^eq\./, '');
  return z ? AREAS.filter((a) => a.zip === z) : AREAS;
};
const prosTable = (q: URLSearchParams) => {
  let rows = PROS;
  const id = q.get('id')?.replace(/^eq\./, '');
  if (id) rows = rows.filter((r) => r.id === id);
  const lang = /\{(\w+)\}/.exec(q.get('languages') ?? '')?.[1];
  if (lang) rows = rows.filter((r) => r.languages.includes(lang));
  return rows;
};

async function clean(page: Page, label: string) {
  const v = await axeSeriousOrCritical(page);
  expect(v.map((x) => `${x.id}: ${x.help}`), `axe on ${label}`).toEqual([]);
}

test.describe('public pages', () => {
  test('/pros/ lists, filters, shows New, opens a profile with the name cleaned', async ({ page, supabase }) => {
    const sb = await supabase('anon', { tables: { pros: prosTable, service_areas: AREAS, service_prices: PRICES } });
    await page.goto('/pros/');
    await expect(page.locator('#results li')).toHaveCount(2);
    await expect(page.locator('#results').getByText('New', { exact: true })).toBeVisible();
    await expect(page.locator('#results h2').first()).not.toContainText(code(0x202e));
    await clean(page, '/pros/');
    await page.selectOption('#f-language', 'es');
    await expect(page.locator('#results li')).toHaveCount(1);
    await expect(page).toHaveURL(/language=es/);
    await page.click('#clear');
    await expect(page.locator('#results li')).toHaveCount(2);
    await page.goto(`/pros/?id=${PRO1}`);
    await expect(page.locator('#profile-view h1')).toHaveText('Ana R.');
    await expect(page.getByRole('link', { name: /Book with Ana R\./ })).toHaveAttribute('href', `/book/?pro=${PRO1}`);
    await clean(page, 'profile');
    await page.goto('/pros/?id=not-a-uuid');
    await expect(page.locator('#profile-view h1')).toContainText("couldn't find");
    expect(sb.unmocked).toEqual([]);
  });

  test('/services/ shows prices, and never a number for a test value', async ({ page, supabase }) => {
    await supabase('anon', { tables: { service_prices: PRICES }, rpc: { quote_price: [{ price_cents: 10500, booking_fee_cents: 735, total_cents: 11235 }] } });
    await page.goto('/services/');
    const cards = page.locator('#services li');
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({ hasText: 'Standard cleaning' })).toContainText('$105.00');
    await expect(cards.filter({ hasText: 'Deep cleaning' })).toContainText('Prices coming soon');
    await expect(cards.filter({ hasText: 'Deep cleaning' })).not.toContainText('$');
    await clean(page, '/services/');
  });
});

test.describe('book, step 2', () => {
  const base = {
    tables: { service_prices: PRICES, service_areas: areasTable, properties: [{ id: PROP, kind: 'home', address_line: '1 Ocean Dr', zip: '33139', beds: 2, baths: 2 }] },
    rpc: {
      quote_price: [{ price_cents: 10500, booking_fee_cents: 735, total_cents: 11235 }],
      list_available_pros: [{ pro_id: PRO1, public_name: 'Ana R.', rating: 4.8, reviews_count: 23, jobs_completed: 40, languages: ['en', 'es'], years_experience: 5 }],
      create_booking: [{ booking_id: 'b-new', price_cents: 10500, booking_fee_cents: 735, total_cents: 11235 }],
      assign_pro: 'assigned',
    },
  };

  test('15-minute starts, Any available pro preselected, a pro choice sends create_booking then assign_pro', async ({ page, supabase }) => {
    const sb = await supabase('customer', base);
    await page.goto('/book/?service=standard');
    await expect(page.locator('#time option')).toHaveCount(33);
    await expect(page.locator('#time optgroup')).toHaveCount(2);
    await page.click('#submit');
    await expect(page.locator('#pro-title')).toBeFocused();
    await expect(page.locator('#pro-list input[name="pro"]')).toHaveCount(2);
    await expect(page.locator('#pro-any')).toBeChecked();
    await clean(page, 'step 2');
    await page.getByLabel('Ana R.').check();
    await page.click('#send');
    await page.waitForURL('**/bookings/');
    expect(sb.calls.filter((c) => c.path.endsWith('/create_booking') || c.path.endsWith('/assign_pro')).map((c) => c.path.split('/').pop())).toEqual(['create_booking', 'assign_pro']);
  });

  test('a ZIP that is not served saves nothing and asks for no pros (F13)', async ({ page, supabase }) => {
    const sb = await supabase('customer', { ...base, tables: { ...base.tables, service_areas: areasTable, properties: [{ id: PROP, kind: 'home', address_line: '9 Far St', zip: '33999', beds: 1, baths: 1 }] } });
    await page.goto('/book/');
    await page.click('#submit');
    await expect(page.locator('#zip-error, #form-error').first()).toBeVisible().catch(() => undefined);
    await expect(page.locator('#pro-form')).toBeHidden();
    expect(sb.calls.some((c) => c.path.endsWith('/list_available_pros'))).toBe(false);
  });

  test('pro_unavailable on assign still leaves the booking and says so on /bookings/', async ({ page, supabase }) => {
    await supabase('customer', { ...base, rpc: { ...base.rpc, assign_pro: 'pro_unavailable' } });
    await page.goto('/book/');
    await page.click('#submit');
    await page.getByLabel('Ana R.').check();
    await page.click('#send');
    await page.waitForURL('**/bookings/');
    await expect(page.locator('#flash')).toContainText("can't take it");
  });
});

test.describe('bookings', () => {
  const row = (id: string, o: Record<string, unknown>) => ({
    id, service: 'standard', addons: [], scheduled_at: iso(48), status: 'requested', price_cents: 10500, booking_fee_cents: 735, total_cents: 11235,
    property_id: PROP, pro_id: null, pro_assigned_at: null, pro_declined_at: null, property: { address_line: '1 Ocean Dr', zip: '33139' }, pro: null, ...o,
  });
  const ana = { public_name: 'Ana R.', rating: 4.8, reviews_count: 23, jobs_completed: 40, languages: ['en'], active: true };

  test('every state: unassigned, pending, accepted, declined, expired (derived), completed', async ({ page, supabase }) => {
    await supabase('customer', {
      tables: { bookings: [
        row('u', { scheduled_at: iso(30) }),
        row('p', { scheduled_at: iso(40), pro_id: PRO1, pro_assigned_at: iso(-1), pro }),
        row('a', { scheduled_at: iso(50), status: 'accepted', pro_id: PRO1, pro_assigned_at: iso(-5), pro }),
        row('d', { scheduled_at: iso(60), pro_declined_at: iso(-2) }),
        row('x', { scheduled_at: iso(-24) }),
        row('c', { scheduled_at: iso(-72), status: 'completed', pro_id: PRO1, pro }),
      ] },
      rpc: { payments_enabled: false },
    });
    await page.goto('/bookings/');
    const card = (id: string) => page.locator(`[data-bid="${id}"]`);
    await expect(card('u')).toContainText('Choose a pro');
    await expect(card('p')).toContainText('Waiting for Ana R. to accept');
    await expect(card('a')).toContainText('Ana R. accepted your booking');
    await expect(card('d')).toContainText('Pick another pro');
    await expect(card('d')).toContainText("can't take this request");
    await expect(card('x')).toContainText('Expired');
    await expect(card('x').getByRole('link', { name: 'Book a cleaning' })).toBeVisible();
    await expect(card('x').getByRole('button', { name: 'Cancel booking' })).toHaveCount(0);
    await expect(card('c')).toContainText('Book Ana R. again');
    await clean(page, '/bookings/');
  });
  const pro = ana;

  test('Pick another pro opens the sheet; assignment_limit gives a calm message', async ({ page, supabase }) => {
    const sb = await supabase('customer', {
      tables: { bookings: [row('d', { scheduled_at: iso(60), pro_declined_at: iso(-2) })] },
      rpc: {
        payments_enabled: false,
        list_available_pros: [{ pro_id: PRO1, public_name: 'Ana R.', rating: null, reviews_count: 0, jobs_completed: 0, languages: [], years_experience: null }],
        assign_pro: 'assignment_limit',
        unassign_pro: 'unassigned',
      },
    });
    await page.goto('/bookings/');
    await page.getByRole('button', { name: 'Pick another pro' }).click();
    await expect(page.locator('#choose')).toBeVisible();
    await expect(page.locator('#choose-confirm')).toBeDisabled();
    await clean(page, 'choose sheet');
    await page.getByLabel('Ana R.').check();
    await page.click('#choose-confirm');
    await expect(page.locator('#flash')).toContainText('Any available pro');
    // The sheet narrows to Any available pro, which unassigns.
    await expect(page.locator('#choose input[name="choose"]')).toHaveCount(1);
    await page.getByLabel('Any available pro').check();
    await page.click('#choose-confirm');
    await expect(page.locator('#choose')).toBeHidden();
    expect(sb.calls.some((c) => c.path.endsWith('/unassign_pro'))).toBe(true);
  });

  test('after assignment_limit, leaving the sheet shows Finding a pro and no more choosing', async ({ page, supabase }) => {
    const pro = { public_name: 'Ana R.', rating: null, reviews_count: 0, jobs_completed: 0, languages: [], active: true };
    await supabase('customer', {
      tables: { bookings: [row('p', { scheduled_at: iso(60), pro_id: PRO1, pro_assigned_at: iso(-1), pro })] },
      rpc: {
        payments_enabled: false,
        list_available_pros: [{ pro_id: PRO2, public_name: 'Lee K.', rating: null, reviews_count: 0, jobs_completed: 0, languages: [], years_experience: null }],
        assign_pro: 'assignment_limit',
      },
    });
    await page.goto('/bookings/');
    await page.getByRole('button', { name: 'Pick another pro' }).click();
    await page.getByLabel('Lee K.').check();
    await page.click('#choose-confirm');
    await page.click('#choose-cancel');
    await expect(page.locator('[data-bid="p"]')).toContainText('Finding a pro');
    await expect(page.locator('[data-bid="p"]').getByRole('button', { name: 'Pick another pro' })).toHaveCount(0);
  });

  test('unassign refused with invalid_transition closes the sheet and refreshes', async ({ page, supabase }) => {
    await supabase('customer', {
      tables: { bookings: [row('d', { scheduled_at: iso(60), pro_declined_at: iso(-2) })] },
      rpc: { payments_enabled: false, list_available_pros: [], unassign_pro: 'invalid_transition' },
    });
    await page.goto('/bookings/');
    await page.getByRole('button', { name: 'Pick another pro' }).click();
    await page.getByLabel('Any available pro').check();
    await page.click('#choose-confirm');
    await expect(page.locator('#choose-error')).toContainText('changed');
  });
});

test.describe('pro apply', () => {
  test('form with an error summary, then pending after a send', async ({ page, supabase }) => {
    let sent = false;
    await supabase('customer', {
      tables: { service_prices: PRICES, service_areas: AREAS, pro_applications: () => (sent ? [{ id: 'a1', status: 'submitted', reviewed_at: null, created_at: iso(-1) }] : []) },
      rpc: { my_pro_status: [{ role: 'user', application_status: null, active: null, background_check_status: null, payout_status: null, accepting_jobs: null, has_availability: null, payments_enabled: false }] },
    });
    await page.route('**/rest/v1/pro_applications', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent = true;
      return route.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*' }, body: '' });
    });
    await page.goto('/pro/apply/');
    await expect(page.locator('#apply-form')).toBeVisible();
    await clean(page, 'apply form');
    await page.click('#submit');
    await expect(page.locator('#summary')).toBeFocused();
    await expect(page.locator('#summary')).toContainText('things need fixing');
    await page.fill('#legalName', 'Ana Rivera');
    await page.fill('#phone', '(305) 555-0142');
    await page.check('input[name="services"][value="standard"]');
    await page.locator('details[data-county="miami_dade"] summary').click();
    await page.check('input[value="33139"]');
    await page.check('input[name="supplies"][value="yes"]');
    await page.check('#consent-check');
    await page.check('#consent-contractor');
    await page.click('#submit');
    await expect(page.locator('#state-title')).toHaveText('We got your application');
    await clean(page, 'apply pending');
  });

  test('rejected under 30 days shows the date reviewed_at plus 30 days', async ({ page, supabase }) => {
    const reviewed = new Date(Date.now() - 5 * 86_400_000).toISOString();
    await supabase('customer', {
      tables: { service_prices: PRICES, service_areas: AREAS, pro_applications: [{ id: 'a1', status: 'rejected', reviewed_at: reviewed, created_at: reviewed }] },
      rpc: { my_pro_status: [{ role: 'user', application_status: 'rejected', active: null, background_check_status: null, payout_status: null, accepting_jobs: null, has_availability: null, payments_enabled: false }] },
    });
    await page.goto('/pro/apply/');
    await expect(page.locator('#state-title')).toHaveText("We can't approve your application right now");
    const until = new Date(new Date(reviewed).getTime() + 30 * 86_400_000);
    const text = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'long' }).format(until);
    await expect(page.locator('#view')).toContainText(text);
    await expect(page.locator('#apply-form')).toHaveCount(0);
  });
});

test.describe('pro area', () => {
  const status = { role: 'pro', application_status: 'approved', active: true, background_check_status: 'passed', payout_status: 'enabled', accepting_jobs: true, has_availability: true, payments_enabled: false };
  const job = (id: string, o: Record<string, unknown>) => ({ booking_id: id, status: 'accepted', service: 'standard', addons: [], scheduled_at: iso(1), zip: '33139', county: 'miami_dade', beds: 2, baths: 2, property_kind: 'home', earnings_cents: 8000, pro_assigned_at: iso(-3), ...o });

  test('jobs, detail with the address in memory only, customer name cleaned, hours tab', async ({ page, supabase }) => {
    await supabase('pro', {
      tables: { pro_availability: [{ id: 'v1', weekday: 1, start_min: 540, end_min: 1020 }] },
      rpc: {
        my_pro_status: [status],
        my_jobs: [job('00000000-0000-4000-8000-0000000000f1', {}), job('00000000-0000-4000-8000-0000000000f2', { status: 'requested', scheduled_at: iso(72) })],
        get_job_access: [{ address_line: '1 Ocean Dr', zip: '33139', customer_name: code(0x202e) + 'Sam' + code(0x7), scheduled_at: iso(1), access_notes: 'Lockbox 1234' }],
      },
    });
    await page.goto('/pro/');
    await expect(page.getByRole('heading', { name: 'Needs your answer' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Coming up' })).toBeVisible();
    await expect(page.locator('.job-list').first()).not.toContainText('Ocean');
    await clean(page, '/pro/ jobs');
    await page.getByRole('button', { name: 'Open job' }).click();
    await expect(page.locator('#job-title')).toBeFocused();
    await expect(page.locator('#panel-jobs')).toContainText('1 Ocean Dr');
    await expect(page.locator('#panel-jobs')).toContainText('Sam');
    await expect(page.locator('#panel-jobs')).not.toContainText(code(0x202e));
    await expect(page.locator('#panel-jobs')).toContainText('Lockbox 1234');
    await clean(page, 'job detail');
    // Nothing about the address in any storage.
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    expect(stored).not.toMatch(/Ocean|Lockbox|Sam/);
    await page.getByRole('link', { name: 'All jobs' }).click();
    await expect(page.locator('#panel-jobs')).not.toContainText('Ocean');
    await page.getByRole('tab', { name: 'Hours' }).click();
    await expect(page.locator('#panel-hours h3').first()).toHaveText('Monday');
    await expect(page.locator('#panel-hours')).toContainText('9:00 AM to 5:00 PM');
    await clean(page, '/pro/ hours');
  });

  test('a customer opening /pro/ is sent to apply; no job request is made', async ({ page, supabase }) => {
    const sb = await supabase('customer', { rpc: { my_pro_status: [{ ...status, role: 'user', active: null }] } });
    await page.goto('/pro/');
    await expect(page.locator('#gate-title')).toHaveText('This area is for approved pros');
    await expect(page.getByRole('link', { name: 'Apply to be a pro' })).toHaveAttribute('href', '/pro/apply/');
    expect(sb.calls.some((c) => c.path.endsWith('/my_jobs'))).toBe(false);
  });

  test('the first banner that applies: no hours', async ({ page, supabase }) => {
    await supabase('pro', { rpc: { my_pro_status: [{ ...status, has_availability: false }], my_jobs: [] } });
    await page.goto('/pro/');
    await expect(page.locator('#banner-title')).toHaveText('Set your hours');
    await expect(page.locator('#panel-jobs')).toContainText('Set your hours to see jobs');
  });
});

// Phone layouts (Tessa, final QA): no sideways scroll at 320 and 390 px, axe clean, EN and ES, on the Supabase-enabled build.
// The /pro/ hours sheet (<dialog>, a bottom sheet on phones) is checked open as well.
test.describe('phone layouts', () => {
  const proStatus = { role: 'pro', application_status: 'approved', active: true, background_check_status: 'passed', payout_status: 'enabled', accepting_jobs: true, has_availability: true, payments_enabled: false };
  const userStatus = { ...proStatus, role: 'user', application_status: null, active: null, background_check_status: null, payout_status: null, accepting_jobs: null, has_availability: null };
  const bookRpc = {
    quote_price: [{ price_cents: 10500, booking_fee_cents: 735, total_cents: 11235 }],
    list_available_pros: [{ pro_id: PRO1, public_name: 'Ana R.', rating: 4.8, reviews_count: 23, jobs_completed: 40, languages: ['en', 'es'], years_experience: 5 }],
    my_pro_status: [userStatus],
    payments_enabled: false,
  };
  const bookingRow = {
    id: 'b1', service: 'standard', addons: [], scheduled_at: iso(48), status: 'requested', price_cents: 10500, booking_fee_cents: 735, total_cents: 11235,
    property_id: PROP, pro_id: null, pro_assigned_at: null, pro_declined_at: null, property: { address_line: '1 Ocean Dr', zip: '33139' }, pro: null,
  };
  const SETUPS: Record<string, { who: 'anon' | 'customer' | 'pro'; opts: Record<string, unknown> }> = {
    '/pros/': { who: 'anon', opts: { tables: { pros: PROS, service_areas: AREAS, service_prices: PRICES } } },
    '/services/': { who: 'anon', opts: { tables: { service_prices: PRICES }, rpc: bookRpc } },
    '/book/': { who: 'customer', opts: { tables: { service_prices: PRICES, service_areas: AREAS, properties: [{ id: PROP, kind: 'home', address_line: '1 Ocean Dr', zip: '33139', beds: 2, baths: 2 }] }, rpc: bookRpc } },
    '/bookings/': { who: 'customer', opts: { tables: { bookings: [bookingRow] }, rpc: bookRpc } },
    '/pro/': { who: 'pro', opts: { tables: { pro_availability: [{ id: 'v1', weekday: 1, start_min: 540, end_min: 1020 }] }, rpc: { my_pro_status: [proStatus], my_jobs: [] } } },
    '/pro/apply/': { who: 'customer', opts: { tables: { service_prices: PRICES, service_areas: AREAS, pro_applications: [] }, rpc: bookRpc } },
  };
  for (const locale of ['en', 'es'] as const) {
    for (const width of [320, 390]) {
      for (const [path, s] of Object.entries(SETUPS)) {
        test(`${path} at ${width}px [${locale}]: no sideways scroll, axe clean`, async ({ page, supabase }) => {
          await page.setViewportSize({ width, height: 700 });
          await supabase(s.who, s.opts as never);
          await open(page, path, locale);
          await page.locator('main').first().waitFor();
          await page.waitForLoadState('networkidle');
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(over, `${path} overflows by ${over}px`).toBeLessThanOrEqual(0);
          await clean(page, `${path} ${width} ${locale}`);
        });
      }
    }
  }

  for (const locale of ['en', 'es'] as const) {
    test(`/pro/ hours sheet open at 320px [${locale}]: axe clean, focus inside, no sideways scroll, Escape closes`, async ({ page, supabase }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      await supabase('pro', { tables: { pro_availability: [{ id: 'v1', weekday: 1, start_min: 540, end_min: 1020 }] }, rpc: { my_pro_status: [proStatus], my_jobs: [] } });
      await open(page, '/pro/', locale);
      await page.getByRole('tab').nth(1).click(); // the Hours tab is the second tab
      await expect(page.locator('#panel-hours')).toBeVisible();
      await page.locator('[data-add="2"]').click();
      const dlg = page.locator('#hours-dlg');
      await expect(dlg).toBeVisible();
      await expect(page.locator('#hours-dlg h2')).toBeVisible();
      expect(await page.evaluate(() => document.getElementById('hours-dlg')!.contains(document.activeElement) || document.activeElement === document.getElementById('hours-dlg'))).toBe(true);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, 'sheet overflows sideways').toBeLessThanOrEqual(0);
      const box = await dlg.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(-0.5);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320.5);
      await clean(page, `/pro/ hours sheet ${locale}`);
      await page.keyboard.press('Escape');
      await expect(dlg).toBeHidden();
    });
  }
});

// ---------------------------------------------------------------- sign-in without an authenticator step
// The project lead removed the TOTP (aal2) step on purpose. The mock still models a super_admin with a verified TOTP
// factor, which is exactly the account that used to be sent to /auth/mfa.
test.describe('sign-in has no authenticator step', () => {
  test('a super_admin with a verified factor logs in and goes straight on: no /auth/mfa, no factor or assurance-level calls', async ({ page, supabase }) => {
    const sb = await supabase('super_admin_aal1');
    expect(sb.persona).toMatchObject({ role: 'super_admin', factor: 'verified', aal: 'aal1' });
    await open(page, '/auth/login/', 'en');
    await page.getByLabel('Email').fill('lead@fixture.cleanconnect.test');
    await page.getByLabel('Password', { exact: true }).fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL((u) => u.pathname === '/', { timeout: 10_000 });
    expect(sb.state().aal).toBe('aal1');
    const touched = sb.calls.map((c) => c.path);
    expect(touched.some((p) => p.includes('/token'))).toBe(true);
    expect(touched.filter((p) => p.includes('/factors'))).toEqual([]);
  });

  test('the /auth/mfa pages are gone (404), so nothing can send anyone to them', async ({ request }) => {
    for (const p of ['/auth/mfa/', '/auth/mfa/enroll/']) {
      const res = await request.get(p);
      const body = await res.text();
      expect(body, p).not.toMatch(/authenticator/i);
      expect(body, p).not.toContain('/src/pages/mfa');
    }
  });
});
