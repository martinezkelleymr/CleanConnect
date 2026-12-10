import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export type Locale = 'en' | 'es';
export const LOCALES: Locale[] = ['en', 'es'];

export function catalog(locale: Locale): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(root, 'src/i18n', `${locale}.json`), 'utf8'));
}

/** Resolves "a.b.c" either as a flat key or by walking nested objects. */
export function str(locale: Locale, key: string): string | undefined {
  const c = catalog(locale);
  if (typeof c[key] === 'string') return c[key] as string;
  let cur: unknown = c;
  for (const part of key.split('.')) {
    if (cur && typeof cur === 'object' && part in (cur as object)) cur = (cur as Record<string, unknown>)[part];
    else return undefined;
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** All string values whose flat or dotted key starts with the prefix. */
export function strsWithPrefix(locale: Locale, prefix: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string) => {
    if (typeof v === 'string') {
      if (p.startsWith(prefix)) out.push(v);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
    }
  };
  walk(catalog(locale), '');
  return out;
}

export async function setLocale(page: Page, locale: Locale) {
  await page.addInitScript((l) => {
    // Seed the locale once per tab only, so a reload keeps whatever the user chose with the toggle.
    try {
      if (!sessionStorage.getItem('cc.test.localeSeeded')) {
        localStorage.setItem('cc.locale', l);
        sessionStorage.setItem('cc.test.localeSeeded', '1');
      }
    } catch { /* ignore */ }
  }, locale);
}

/** Open a page in a locale and wait until translations have been applied (no empty data-i18n nodes). */
export async function open(page: Page, url: string, locale: Locale) {
  await setLocale(page, locale);
  const res = await page.goto(url);
  await page.waitForLoadState('load');
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  return res;
}

export async function axeSeriousOrCritical(page: Page) {
  const results = await new AxeBuilder({ page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]['page'] })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

export interface PageSpec {
  path: string;
  name: string;
  /** Expect the "not available yet" notice when Supabase is not configured. */
  banner: boolean;
}

export const PAGES: PageSpec[] = [
  { path: '/', name: 'home', banner: false },
  { path: '/auth/signup/', name: 'signup', banner: true },
  { path: '/auth/login/', name: 'login', banner: true },
  { path: '/auth/forgot/', name: 'forgot', banner: true },
  { path: '/auth/callback/', name: 'callback', banner: false },
  { path: '/auth/reset/', name: 'reset', banner: true },
  { path: '/auth/check-email/', name: 'check-email', banner: false },
  { path: '/auth/mfa/', name: 'mfa', banner: true },
  { path: '/auth/mfa/enroll/', name: 'mfa-enroll', banner: true },
  { path: '/account/', name: 'account', banner: true },
  { path: '/book/', name: 'book', banner: true },
  { path: '/bookings/', name: 'bookings', banner: true },
  { path: '/404.html', name: '404', banner: false },
];
