// The console's own language toggle (the console does not load the site shell, PP4). Same markup and behavior as
// the site toggle: two buttons with aria-pressed, a visible short label first, then the full name for screen readers.
import { getLocale, setLocale, t, type Locale } from '../i18n/index';
import { el } from './dom';

export function renderLangToggle(host: HTMLElement, onChange: () => void): void {
  host.replaceChildren();
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', t('common.language.label'));
  host.classList.add('lang-toggle');
  const current = getLocale();
  for (const l of ['en', 'es'] as Locale[]) {
    const b = el('button', { type: 'button', class: 'btn btn--ghost', lang: l, 'aria-pressed': String(l === current) },
      el('span', {}, t(l === 'en' ? 'common.language.enShort' : 'common.language.esShort')),
      el('span', { class: 'visually-hidden' }, ` ${t(l === 'en' ? 'common.language.en' : 'common.language.es')}`));
    b.addEventListener('click', () => {
      if (l === getLocale()) return;
      setLocale(l);
      onChange();
      renderLangToggle(host, onChange);
      host.querySelector<HTMLButtonElement>(`[lang="${l}"]`)?.focus();
    });
    host.append(b);
  }
}
