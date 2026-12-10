import '../main';
import { beginReset, setNewPassword } from '../auth/reset';
import { checkPassword } from '../auth/password';
import { takeNext } from '../auth/next';
import { t } from '../i18n';
import { $, isBusy, isStandalone, setBusy, setFieldError, setFormError, showPanel, wireChecklist, wirePasswordToggle } from './_ui';

const form = $<HTMLFormElement>('#reset-form');
const password = $<HTMLInputElement>('#password');
const submit = $<HTMLButtonElement>('#submit');

wirePasswordToggle(password, $('#password-toggle'), $('#password-live'));
wireChecklist(password, $('#password-rules'));

function setKey(el: HTMLElement, key: string): void {
  el.dataset.i18n = key;
  el.textContent = t(key);
}

beginReset().then((res) => {
  if (res.ok) return showPanel('form');
  const sameDevice = res.messageKey === 'auth.error.sameDevice.title';
  const expired = res.messageKey === 'auth.error.linkExpired.title';
  // Offline, rate-limited and other failures show their own message under the expired-link heading.
  setKey($('#err-title'), sameDevice ? 'auth.error.sameDevice.title' : 'auth.error.linkExpired.title');
  setKey($('#err-body'), sameDevice ? 'auth.error.sameDevice' : expired ? 'auth.error.linkExpired.body' : res.messageKey);
  showPanel('error');
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const pw = password.value;
  if (!checkPassword(pw).ok) {
    setFieldError(password, pw ? 'auth.error.password.rules' : 'auth.error.password.required');
    return password.focus();
  }
  setFieldError(password, null);
  setBusy(submit, true, 'common.loading', 'auth.reset.submit');
  const res = await setNewPassword(pw);
  setBusy(submit, false, 'common.loading', 'auth.reset.submit');
  if (res.ok) {
    password.value = '';
    if (isStandalone()) {
      $<HTMLAnchorElement>('#success-link').href = takeNext();
      return showPanel('success');
    }
    return showPanel('browser');
  }
  if (res.messageKey === 'auth.error.samePassword' || res.messageKey.startsWith('auth.error.password')) {
    setFieldError(password, res.messageKey);
    return password.focus();
  }
  setFormError(res.messageKey);
});
