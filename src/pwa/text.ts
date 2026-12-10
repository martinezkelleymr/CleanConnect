// Text for the PWA UI. The catalogs (src/i18n/*.json) belong to Wren; the keys used here (offline.*, install.*,
// pwa.update.*) are added there. Until they exist, the English text passed here is shown, never the raw key.
import { t } from '../i18n';

export function tt(key: string, fallback: string): string {
  const text = t(key);
  return text === key ? fallback : text;
}

/** Fills every [data-pwa-i18n="key"] element. The English text written in the HTML is the fallback. */
export function applyPwaText(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-pwa-i18n]').forEach((el) => {
    const key = el.dataset.pwaI18n;
    if (!key) return;
    el.dataset.pwaEn ??= el.textContent ?? '';
    el.textContent = tt(key, el.dataset.pwaEn);
  });
  root.querySelectorAll<HTMLElement>('[data-pwa-i18n-attr]').forEach((el) => {
    for (const pair of (el.dataset.pwaI18nAttr ?? '').split(';')) {
      const i = pair.indexOf(':');
      if (i < 1) continue;
      const attr = pair.slice(0, i).trim();
      const key = pair.slice(i + 1).trim();
      const store = `pwaEn_${attr.replace(/[^a-z]/gi, '')}`;
      el.dataset[store] ??= el.getAttribute(attr) ?? '';
      el.setAttribute(attr, tt(key, el.dataset[store] ?? ''));
    }
  });
}
