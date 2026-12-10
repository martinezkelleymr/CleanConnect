// Entry for /console/ (console/index.html). Imports only src/console/** and src/auth/** (PP4); not src/main.ts, the
// site shell or the PWA code. The page has its own minimal header: brand, "Back to site", the language toggle.
//
// W2-2(b): the console refuses to start in a window that another page opened (window.opener set). COOP same-origin
// on /console/* already severs a cross-origin opener; this also covers a same-origin opener, which could otherwise
// script this window. Nothing is fetched and no token is read in that case.
import { relabel, start } from './app';
import { el } from './dom';
import { applyTranslations, t } from './i18n';
import { renderLangToggle } from './lang';

function refuseOpener(main: HTMLElement): void {
  main.removeAttribute('aria-busy');
  const h1 = el('h1', { tabindex: -1 }, t('console.opener.title'));
  main.replaceChildren(h1, el('p', {}, t('console.opener.body')));
  h1.focus();
}

function init(): void {
  const main = document.getElementById('main');
  if (!main) return;
  applyTranslations();
  let opened = false;
  try { opened = window.opener !== null; } catch { opened = true; }
  if (opened) {
    try { window.opener = null; } catch { /* ignore */ }
    refuseOpener(main);
    return;
  }
  const lang = document.querySelector<HTMLElement>('[data-console-lang]');
  if (lang) renderLangToggle(lang, () => { applyTranslations(); relabel(); });
  start(main);
}

init();
