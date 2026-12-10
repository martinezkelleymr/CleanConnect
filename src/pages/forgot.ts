import '../main';
import { forgotPassword } from '../auth/flows';
import { t } from '../i18n';
import { onLocaleChange } from '../main';
import { $, PENDING_RESET, isBusy, isStandalone, readEmail, recallEmail, rememberEmail, setBusy, setFormError, showPanel, startCooldown } from './_ui';

const form = $<HTMLFormElement>('#forgot-form');
const email = $<HTMLInputElement>('#email');
const submit = $<HTMLButtonElement>('#submit');
const resend = $<HTMLButtonElement>('#resend');
const sentBody = $('#sent-body');
let sentTo = '';

email.value = recallEmail();
$('#ios-note').hidden = !isStandalone();
const paintSent = (): void => { if (sentTo) sentBody.textContent = t('auth.forgot.sent.body', { email: sentTo }); };
onLocaleChange(paintSent);
// TODO(Argus): Turnstile before the request, when its site key is approved for the bundle.

async function send(address: string): Promise<boolean> {
  const res = await forgotPassword(address);
  if (!res.ok) {
    setFormError(res.messageKey, $('[data-form-error]'));
    return false;
  }
  return true;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const address = readEmail(email);
  if (!address) return email.focus();
  setBusy(submit, true, 'common.loading', 'auth.forgot.submit');
  const ok = await send(address);
  setBusy(submit, false, 'common.loading', 'auth.forgot.submit');
  if (!ok) return;
  sentTo = address;
  rememberEmail(address);
  if (isStandalone()) {
    try { localStorage.setItem(PENDING_RESET, JSON.stringify({ email: address, at: Date.now() })); } catch { /* ignore */ }
  }
  paintSent();
  showPanel('sent');
  startCooldown(resend, $('#resend-status'));
});

resend.addEventListener('click', async () => {
  if (resend.disabled) return;
  const ok = await send(sentTo);
  const status = $('#resend-status');
  if (ok) { status.textContent = t('auth.checkEmail.sent', { email: sentTo }); startCooldown(resend, status); }
  else status.textContent = t('auth.error.generic');
});
