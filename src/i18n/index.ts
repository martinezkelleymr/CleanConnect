// CleanConnect i18n: no dependencies. Keys are flat strings ("auth.login.title").
// Spanish is a draft until Maria signs off (see es.json _meta).
import en from './en.json';
import es from './es.json';

export type Locale = 'en' | 'es';

type Catalog = Record<string, unknown>;

const STORAGE_KEY = 'cc.locale';
const catalogs: Record<Locale, Catalog> = { en: en as Catalog, es: es as Catalog };

function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'es';
}

export function getLocale(): Locale {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // Storage can be blocked; fall through to the browser language.
  }
  const lang = (globalThis.navigator?.language ?? '').toLowerCase();
  return lang.startsWith('es') ? 'es' : 'en';
}

export function setLocale(l: Locale): void {
  if (!isLocale(l)) return;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, l);
  } catch {
    // Ignore: the language still changes for this page view.
  }
  if (typeof document !== 'undefined') document.documentElement.lang = l;
}

function lookup(locale: Locale, key: string): string | undefined {
  const value = catalogs[locale][key];
  return typeof value === 'string' ? value : undefined;
}

// Falls back to English, then to the key itself. {name} placeholders are filled from vars;
// a placeholder with no value is left as written.
export function t(key: string, vars?: Record<string, string | number>): string {
  const text = lookup(getLocale(), key) ?? lookup('en', key) ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

// [data-i18n="key"] sets textContent.
// [data-i18n-attr="attr:key;attr2:key2"] sets attributes (aria-label, placeholder, alt, content...).
export function applyTranslations(root: ParentNode = document): void {
  if (typeof document !== 'undefined') document.documentElement.lang = getLocale();

  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });

  root.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((el) => {
    const spec = el.getAttribute('data-i18n-attr') ?? '';
    for (const pair of spec.split(';')) {
      const i = pair.indexOf(':');
      if (i < 1) continue;
      const attr = pair.slice(0, i).trim();
      const key = pair.slice(i + 1).trim();
      if (attr && key) el.setAttribute(attr, t(key));
    }
  });
}
