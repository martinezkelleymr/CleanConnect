// The Agent Console's own i18n (PP4, Argus 2026-12-10): the console's import closure must sit entirely inside the
// console write-deny list, CSS and JSON included, so it cannot load src/i18n/*.json (agent-writable data). Same API
// and the same stored language choice (localStorage "cc.locale") as src/i18n/index.ts.
import en from './strings/en.json';
import es from './strings/es.json';

export type Locale = 'en' | 'es';

const STORAGE_KEY = 'cc.locale';
const catalogs: Record<Locale, Record<string, unknown>> = { en, es };

const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'es';

export function getLocale(): Locale {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch { /* storage can be blocked */ }
  return (globalThis.navigator?.language ?? '').toLowerCase().startsWith('es') ? 'es' : 'en';
}

export function setLocale(l: Locale): void {
  if (!isLocale(l)) return;
  try { globalThis.localStorage?.setItem(STORAGE_KEY, l); } catch { /* the change still applies to this view */ }
  if (typeof document !== 'undefined') document.documentElement.lang = l;
}

const lookup = (l: Locale, key: string): string | undefined => {
  const v = catalogs[l][key];
  return typeof v === 'string' ? v : undefined;
};

/** Falls back to English, then to the key. {name} placeholders come from vars. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const text = lookup(getLocale(), key) ?? lookup('en', key) ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, n: string) => (Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : m));
}

/** [data-i18n] sets textContent; [data-i18n-attr="attr:key;..."] sets attributes. */
export function applyTranslations(root: ParentNode = document): void {
  if (typeof document !== 'undefined') document.documentElement.lang = getLocale();
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key) node.textContent = t(key);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((node) => {
    for (const pair of (node.getAttribute('data-i18n-attr') ?? '').split(';')) {
      const i = pair.indexOf(':');
      if (i < 1) continue;
      const attr = pair.slice(0, i).trim();
      const key = pair.slice(i + 1).trim();
      if (attr && key) node.setAttribute(attr, t(key));
    }
  });
}
