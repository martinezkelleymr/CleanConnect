import '../main';
import { handleCallback } from '../auth/callback';
import { t } from '../i18n';
import { $, OAUTH_PENDING, go, showPanel } from './_ui';

const slow = $('#cb-slow');
const timer = window.setTimeout(() => {
  slow.textContent = t('auth.callback.slow');
  slow.hidden = false;
}, 8000);

let viaGoogle = false;
try { viaGoogle = sessionStorage.getItem(OAUTH_PENDING) === '1'; sessionStorage.removeItem(OAUTH_PENDING); } catch { /* ignore */ }

function fail(key: string): void {
  const title = $('#cb-error-title');
  const bodyEl = $('#cb-error-body');
  const action = $<HTMLAnchorElement>('#cb-error-action');
  let titleKey = key;
  let bodyKey: string | null = null;
  let actionKey = 'auth.common.tryAgain';
  let href = '/auth/login/';
  if (key === 'auth.error.linkExpired.title') {
    bodyKey = 'auth.error.linkExpired.body';
    actionKey = 'auth.error.linkExpired.action';
    href = viaGoogle ? '/auth/login/' : '/auth/check-email/';
  } else if (key === 'auth.error.sameDevice.title') {
    bodyKey = 'auth.error.sameDevice';
    actionKey = 'auth.error.linkExpired.action';
    href = '/auth/forgot/';
  }
  title.dataset.i18n = titleKey;
  title.textContent = t(titleKey);
  if (bodyKey) { bodyEl.dataset.i18n = bodyKey; bodyEl.textContent = t(bodyKey); } else bodyEl.hidden = true;
  action.dataset.i18n = actionKey;
  action.textContent = t(actionKey);
  action.href = href;
  document.title = t(titleKey);
  showPanel('error');
}

handleCallback().then((res) => {
  window.clearTimeout(timer);
  if (!res.ok) return fail(res.messageKey);
  const dest = res.data.redirectTo;
  if (viaGoogle || dest.startsWith('/auth/mfa')) return go(dest);
  $<HTMLAnchorElement>('#confirmed-link').href = dest;
  showPanel('confirmed');
});
