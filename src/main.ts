// Shared boot for every page: locale, language toggle, "not configured" banner.
import { applyTranslations, getLocale, setLocale, t, type Locale } from './i18n';
import { isAuthConfigured } from './auth/config';
import { initPwa } from './pwa';
import { initShell } from './pages/shell';

const listeners = new Set<() => void>();

/** Run `cb` after the language changes, to re-render text that was set from script. */
export function onLocaleChange(cb: () => void): void {
  listeners.add(cb);
}

function renderToggle(): void {
  document.querySelectorAll<HTMLElement>('[data-lang-toggle]').forEach((host) => {
    host.replaceChildren();
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', t('common.language.label'));
    host.classList.add('lang-toggle');
    const current = getLocale();
    (['en', 'es'] as Locale[]).forEach((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn--ghost';
      b.lang = l;
      // Visible short label first, full language name for screen readers after it, so the
      // accessible name starts with the visible text (WCAG 2.5.3 Label in Name).
      const short = document.createElement('span');
      short.textContent = t(l === 'en' ? 'common.language.enShort' : 'common.language.esShort');
      const full = document.createElement('span');
      full.className = 'visually-hidden';
      full.textContent = ` ${t(l === 'en' ? 'common.language.en' : 'common.language.es')}`;
      b.append(short, full);
      b.setAttribute('aria-pressed', String(l === current));
      b.addEventListener('click', () => {
        if (l === getLocale()) return;
        setLocale(l);
        refresh();
        document.querySelector<HTMLButtonElement>(`[data-lang-toggle] [lang="${l}"]`)?.focus();
      });
      host.append(b);
    });
  });
}

function renderBanner(): void {
  if (!document.body.hasAttribute('data-auth') || isAuthConfigured()) return;
  document.body.dataset.authConfigured = 'false';
  document.querySelectorAll<HTMLButtonElement>('[data-requires-auth]').forEach((b) => {
    b.disabled = true;
  });
  if (document.getElementById('cc-not-configured')) return;
  const box = document.createElement('div');
  box.id = 'cc-not-configured';
  box.className = 'banner';
  box.setAttribute('role', 'status');
  const h = document.createElement('p');
  h.className = 'banner__title';
  h.dataset.i18n = 'auth.notConfigured.title';
  const p = document.createElement('p');
  p.className = 'banner__body';
  p.dataset.i18n = 'auth.notConfigured.body';
  box.append(h, p);
  document.querySelector('main')?.prepend(box);
}

function refresh(): void {
  applyTranslations();
  renderToggle();
  listeners.forEach((cb) => cb());
}

renderBanner();
refresh();
initShell(onLocaleChange);
initPwa();
