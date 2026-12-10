// DOM helpers for the marketplace pages (pros, services, book, bookings, pro, apply). No innerHTML anywhere:
// every string goes through textContent or a text node.
import { onLocaleChange } from '../main';
import { t } from '../i18n';
import { cleanName } from '../booking/text';
import { listJoin } from '../booking/time';

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | boolean | number | null | undefined>;

/** Tiny element builder. A string attribute `i18n` sets data-i18n and the text; `text` sets textContent. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') el.textContent = String(v);
    else if (k === 'i18n') { el.dataset.i18n = String(v); el.textContent = t(String(v)); }
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}

// Interim text for keys that are not in the catalog yet. Remove an entry when Wren adds the key.
const FALLBACK: Record<string, { en: string; es: string }> = {
  'bookings.error.assignLimit': {
    en: "You've tried several pros for this booking. Choose Any available pro and we'll find one for you.",
    es: 'Ya probó con varios profesionales para esta reserva. Elija Cualquier profesional disponible y buscaremos uno.',
  },
};

/** t() with the interim fallback for a missing key. */
export function tx(key: string, vars?: Record<string, string | number>): string {
  const v = t(key, vars);
  if (v !== key) return v;
  const f = FALLBACK[key];
  return f ? (document.documentElement.lang === 'es' ? f.es : f.en) : key;
}

export const clear = (el: Element): void => el.replaceChildren();

/** Re-render on a language change (the page's render function must be idempotent). */
export const onLang = (fn: () => void): void => onLocaleChange(fn);

/** One polite status line per page. */
export function announce(el: HTMLElement, key: string | null, vars?: Record<string, string | number>): void {
  delete el.dataset.i18n;
  el.textContent = key ? t(key, vars) : '';
}

export function langNames(codes: string[]): string {
  return listJoin(codes.map((c) => t(`lang.${c}`)).filter((n) => !n.startsWith('lang.')));
}

export function serviceName(code: string): string {
  const k = `service.${code}`;
  const v = t(k);
  return v === k ? code : v;
}

/** Rating "4.8 (23)" with 3 or more reviews, otherwise the word New. Never "0.0". */
export function ratingEl(rating: number | null, count: number): HTMLElement {
  if (rating !== null && count >= 3) {
    const r = h('span', { class: 'rating', role: 'img', 'aria-label': t('pros.card.rating', { rating: rating.toFixed(1), count }) });
    r.append(h('span', { 'aria-hidden': 'true', text: rating.toFixed(1) }), ' ', h('span', { class: 'rating__count', 'aria-hidden': 'true', text: `(${count})` }));
    return r;
  }
  return h('span', { class: 'badge badge--info', 'aria-label': t('pros.card.newLabel'), text: t('pros.rating.new') });
}

export interface ProFacts { rating: number | null; reviews_count: number; jobs_completed: number; years_experience: number | null; languages: string[] }

/** Lines under a pro's name (jobs, years, languages). Plain text. */
export function proFactLines(p: ProFacts): string[] {
  const out = [t('pros.card.jobs', { count: p.jobs_completed })];
  if (p.years_experience !== null && p.years_experience !== undefined) out.push(t('pros.card.years', { count: p.years_experience }));
  const l = langNames(p.languages);
  if (l) out.push(t('pros.card.languages', { languages: l }));
  return out;
}

/** Skeleton cards that appear only after 400 ms (no flash on a fast load). Returns a cancel function. */
export function skeletonAfter(host: HTMLElement, count = 3, delay = 400): () => void {
  const id = window.setTimeout(() => {
    host.setAttribute('aria-busy', 'true');
    clear(host);
    for (let i = 0; i < count; i++) {
      host.append(h('li', { class: 'skeleton-card', 'aria-hidden': 'true' }, h('span', { class: 'skeleton skeleton--title' }), h('span', { class: 'skeleton' }), h('span', { class: 'skeleton skeleton--short' })));
    }
  }, delay);
  return () => { window.clearTimeout(id); host.removeAttribute('aria-busy'); };
}

/** Offline banner management: shows `bannerKey` while offline, runs `onBack` once when the connection returns. */
export function watchOnline(banner: HTMLElement, bannerKey: string, onBack: () => void): () => boolean {
  const paint = (): void => {
    const off = navigator.onLine === false;
    banner.hidden = !off;
    if (off) { banner.dataset.i18n = bannerKey; banner.textContent = t(bannerKey); } else { delete banner.dataset.i18n; banner.textContent = ''; }
  };
  window.addEventListener('offline', paint);
  window.addEventListener('online', () => { paint(); onBack(); });
  paint();
  return () => navigator.onLine === false;
}

/** A confirm dialog (role=alertdialog) with the SAFE button focused first. Resolves true on confirm. */
export function confirmDialog(o: { titleKey: string; bodyKeys: string[]; keepKey: string; confirmKey: string; opener?: HTMLElement | null }): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog', role: 'alertdialog', 'aria-labelledby': 'cf-title', 'aria-describedby': 'cf-body' });
    const keep = h('button', { type: 'button', class: 'btn btn--secondary', text: t(o.keepKey) });
    const ok = h('button', { type: 'button', class: 'btn btn--primary', text: t(o.confirmKey) });
    dlg.append(
      h('h2', { id: 'cf-title', class: 'dialog__title', text: t(o.titleKey) }),
      h('div', { id: 'cf-body', class: 'dialog__body stack' }, ...o.bodyKeys.map((k) => h('p', { text: t(k) }))),
      h('div', { class: 'dialog__actions' }, keep, ok),
    );
    document.body.append(dlg);
    let result = false;
    keep.addEventListener('click', () => dlg.close());
    ok.addEventListener('click', () => { result = true; dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); (o.opener ?? null)?.focus(); resolve(result); });
    dlg.showModal();
    keep.focus();
  });
}

// ---- flash message across a page change (sessionStorage; a public name only, never an address) ----
export const FLASH_KEY = 'cc.flash';
export interface Flash { key: string; vars?: Record<string, string> }
export function setFlash(f: Flash): void { try { sessionStorage.setItem(FLASH_KEY, JSON.stringify(f)); } catch { /* ignore */ } }
export function takeFlash(): Flash | null {
  try {
    const raw = sessionStorage.getItem(FLASH_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(FLASH_KEY);
    if (raw.startsWith('{')) { const f = JSON.parse(raw) as Flash; return typeof f.key === 'string' ? f : null; }
    return { key: raw }; // legacy: a bare key
  } catch { return null; }
}

export const safeName = (v: unknown): string => cleanName(v, 40);

/** Counties of a ZIP list, in the page language. */
export function countyNames(zips: string[], areas: Array<{ zip: string; county: string }>): string[] {
  const set = new Set<string>();
  for (const z of zips) { const a = areas.find((x) => x.zip === z); if (a) set.add(a.county); }
  return [...set].map((c) => t(`county.${c}`));
}
