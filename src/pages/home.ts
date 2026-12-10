import '../main';
import { getSessionUser } from '../auth/flows';
import { isAuthConfigured } from '../auth/config';
import { t } from '../i18n';
import { $, $$, FLASH } from './_ui';

try {
  const key = sessionStorage.getItem(FLASH);
  if (key) {
    sessionStorage.removeItem(FLASH);
    const el = $('#flash');
    el.dataset.i18n = key;
    el.textContent = t(key);
    el.hidden = false;
  }
} catch { /* ignore */ }

if (isAuthConfigured()) {
  void getSessionUser().then((user) => {
    if (!user) return;
    $$('[data-guest]').forEach((el) => { el.hidden = true; });
    $$('[data-member]').forEach((el) => { el.hidden = false; });
  }).catch(() => undefined);
}
