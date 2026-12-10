import '../main';
import { continueWithGoogle, signUp } from '../auth/flows';
import { checkPassword } from '../auth/password';
import { saveNext } from '../auth/next';
import { getLocale } from '../i18n';
import { $, OAUTH_PENDING, go, isBusy, readEmail, recallEmail, rememberEmail, renderLegal, setBusy, setFieldError, setFormError, wireChecklist, wirePasswordToggle } from './_ui';

const form = $<HTMLFormElement>('#signup-form');
const email = $<HTMLInputElement>('#email');
const password = $<HTMLInputElement>('#password');
const submit = $<HTMLButtonElement>('#submit');
const google = $<HTMLButtonElement>('#google');

const next = new URLSearchParams(location.search).get('next');
if (next) saveNext(next);
email.value = recallEmail();

wirePasswordToggle(password, $('#password-toggle'), $('#password-live'));
wireChecklist(password, $('#password-rules'));
renderLegal($('#legal'), 'auth.signup.terms', {
  terms: { href: '/terms/', labelKey: 'auth.signup.termsLink' },
  privacy: { href: '/privacy/', labelKey: 'auth.signup.privacyLink' },
});
email.addEventListener('blur', () => { if (email.value) readEmail(email); });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const address = readEmail(email);
  const pwOk = checkPassword(password.value).ok;
  setFieldError(password, pwOk ? null : password.value ? 'auth.error.password.rules' : 'auth.error.password.required');
  if (!address) return email.focus();
  if (!pwOk) return password.focus();
  setBusy(submit, true, 'auth.signup.submitting', 'auth.signup.submit');
  const res = await signUp({ email: address, password: password.value, locale: getLocale() });
  if (res.ok) {
    rememberEmail(address);
    return go('/auth/check-email/');
  }
  setBusy(submit, false, 'auth.signup.submitting', 'auth.signup.submit');
  if (res.messageKey.startsWith('auth.error.password')) { setFieldError(password, res.messageKey); password.focus(); }
  else if (res.messageKey.startsWith('auth.error.email')) { setFieldError(email, res.messageKey); email.focus(); }
  else setFormError(res.messageKey);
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
