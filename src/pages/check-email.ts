import '../main';
import { resendConfirmation, verifySignupCode } from '../auth/flows';
import { takeNext } from '../auth/next';
import { t } from '../i18n';
import { onLocaleChange } from '../main';
import { $, go, isBusy, isStandalone, recallEmail, setBusy, setFieldError, setFormError, showPanel, startCooldown } from './_ui';

const FAIL_KEY = 'cc.codeFails';
const MAX_FAILS = 10;
const WINDOW_MS = 5 * 60 * 1000;

const email = recallEmail();
const unconfirmed = new URLSearchParams(location.search).get('variant') === 'unconfirmed';
const title = $('#ce-title');
const body = $('#ce-body');
const form = $<HTMLFormElement>('#code-form');
const code = $<HTMLInputElement>('#code');
const submit = $<HTMLButtonElement>('#submit');
const resend = $<HTMLButtonElement>('#resend');
const resendStatus = $('#resend-status');

$('#standalone-tip').hidden = !isStandalone();

function paint(): void {
  if (unconfirmed) {
    title.dataset.i18n = 'auth.error.unconfirmed.title';
    title.textContent = t('auth.error.unconfirmed.title');
  }
  body.textContent = email
    ? t(unconfirmed ? 'auth.error.unconfirmed.body' : 'auth.checkEmail.body', { email })
    : '';
  if (unconfirmed) {
    // "Send the confirmation again" wording for this variant.
    if (!resend.disabled) resend.textContent = t('auth.error.unconfirmed.resend');
  }
}
onLocaleChange(paint);
paint();

type Fails = { n: number; at: number };
function readFails(): Fails {
  try {
    const f = JSON.parse(localStorage.getItem(FAIL_KEY) ?? 'null') as Fails | null;
    if (f && Date.now() - f.at < WINDOW_MS) return f;
  } catch { /* ignore */ }
  return { n: 0, at: Date.now() };
}
function lockIfNeeded(): boolean {
  if (readFails().n < MAX_FAILS) return false;
  code.disabled = true;
  submit.disabled = true;
  setFieldError(code, 'auth.checkEmail.code.locked');
  return true;
}
lockIfNeeded();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit) || lockIfNeeded()) return;
  setFormError(null);
  if (!email) return go('/auth/signup/');
  setBusy(submit, true, 'common.loading', 'auth.checkEmail.submit');
  const res = await verifySignupCode(email, code.value);
  setBusy(submit, false, 'common.loading', 'auth.checkEmail.submit');
  if (res.ok) {
    try { localStorage.removeItem(FAIL_KEY); sessionStorage.removeItem('cc.pendingEmail'); } catch { /* ignore */ }
    $<HTMLAnchorElement>('#done-link').href = takeNext();
    title.dataset.i18n = 'auth.confirmed.title';
    title.textContent = t('auth.confirmed.title');
    body.textContent = '';
    return showPanel('done');
  }
  if (res.messageKey === 'auth.checkEmail.code.invalid') {
    const f = readFails();
    try { localStorage.setItem(FAIL_KEY, JSON.stringify({ n: f.n + 1, at: f.n ? f.at : Date.now() })); } catch { /* ignore */ }
    if (lockIfNeeded()) return;
  }
  setFieldError(code, res.messageKey);
  code.focus();
});

resend.addEventListener('click', async () => {
  if (resend.disabled) return;
  if (!email) return go('/auth/signup/');
  // TODO(Argus): Turnstile before resend, when approved.
  const res = await resendConfirmation(email);
  if (res.ok) {
    resendStatus.textContent = t('auth.checkEmail.sent', { email });
    startCooldown(resend, resendStatus);
  } else {
    resendStatus.textContent = t(res.messageKey);
  }
});
