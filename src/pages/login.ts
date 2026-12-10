import '../main';
import { continueWithGoogle, logIn } from '../auth/flows';
import { saveNext, takeNext } from '../auth/next';
import { UNCONFIRMED_KEY } from '../auth/types';
import { t } from '../i18n';
import { onLocaleChange } from '../main';
import { $, OAUTH_PENDING, PENDING_RESET, go, isBusy, readEmail, recallEmail, rememberEmail, setBusy, setFieldError, setFormError, wirePasswordToggle } from './_ui';

const form = $<HTMLFormElement>('#login-form');
const email = $<HTMLInputElement>('#email');
const password = $<HTMLInputElement>('#password');
const submit = $<HTMLButtonElement>('#submit');
const google = $<HTMLButtonElement>('#google');
const banner = $('#resume-banner');

const next = new URLSearchParams(location.search).get('next');
if (next) saveNext(next);
email.value = recallEmail();
wirePasswordToggle(password, $('#password-toggle'), $('#password-live'));

// iOS installed-app case: the person reset their password in Safari (docs/specs/auth-flow.md 4.6a).
try {
  const raw = localStorage.getItem(PENDING_RESET);
  if (raw) {
    const flag = JSON.parse(raw) as { email?: string; at?: number };
    if (flag.at && Date.now() - flag.at < 24 * 3600 * 1000) {
      if (flag.email && !email.value) email.value = flag.email;
      banner.dataset.i18n = 'auth.resume.reset.banner';
      banner.textContent = t('auth.resume.reset.banner');
      banner.hidden = false;
    } else localStorage.removeItem(PENDING_RESET);
  }
} catch { /* ignore */ }
onLocaleChange(() => { /* banner text is data-i18n, re-rendered by the shared boot */ });

$('#forgot-link').addEventListener('click', () => { if (email.value.trim()) rememberEmail(email.value.trim()); });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const address = readEmail(email);
  if (!password.value) setFieldError(password, 'auth.error.password.required'); else setFieldError(password, null);
  if (!address) return email.focus();
  if (!password.value) return password.focus();
  setBusy(submit, true, 'auth.login.submitting', 'auth.login.submit');
  const res = await logIn({ email: address, password: password.value });
  if (res.ok) {
    try { localStorage.removeItem(PENDING_RESET); } catch { /* ignore */ }
    rememberEmail(address);
    if (res.data.needsEnroll) return go('/auth/mfa/enroll/');
    if (res.data.needsMfa) return go('/auth/mfa/');
    return go(takeNext());
  }
  setBusy(submit, false, 'auth.login.submitting', 'auth.login.submit');
  if (res.messageKey === UNCONFIRMED_KEY) {
    rememberEmail(address);
    return go('/auth/check-email/?variant=unconfirmed');
  }
  setFormError(res.messageKey);
  if (res.messageKey === 'auth.error.credentials') {
    password.value = '';
    password.setAttribute('aria-describedby', 'password-error form-error');
    password.focus();
  }
});

google.addEventListener('click', async () => {
  if (isBusy(google)) return;
  setFormError(null);
  setBusy(google, true, 'auth.google.redirecting', 'auth.common.google');
  try { sessionStorage.setItem(OAUTH_PENDING, '1'); } catch { /* ignore */ }
  const res = await continueWithGoogle();
  if (!res.ok) {
    try { sessionStorage.removeItem(OAUTH_PENDING); } catch { /* ignore */ }
    setBusy(google, false, 'auth.google.redirecting', 'auth.common.google');
    setFormError(res.messageKey);
  }
});
