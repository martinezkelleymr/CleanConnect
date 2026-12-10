import '../main';
import { logOut } from '../auth/flows';
import { getAal, hasVerifiedTotp } from '../auth/mfa';
import { verifyTotp } from '../auth/mfa';
import { getSessionUser } from '../auth/flows';
import { takeNext } from '../auth/next';
import { t } from '../i18n';
import { $, go, isBusy, setBusy, setFieldError, setFormError } from './_ui';

const form = $<HTMLFormElement>('#mfa-form');
const code = $<HTMLInputElement>('#code');
const submit = $<HTMLButtonElement>('#submit');
let fails = 0;

const digits = (): string => code.value.replace(/\s+/g, '');
const sync = (): void => { submit.disabled = !/^[0-9]{6}$/.test(digits()) || code.disabled; };
code.addEventListener('input', () => { sync(); });
sync();

// Guard: needs a signed-in aal1 session with a verified factor.
void (async () => {
  const user = await getSessionUser();
  if (!user) return; // not configured or signed out: the page stays, the banner explains (or Log in below)
  const aal = await getAal();
  if (aal.current === 'aal2') return go(takeNext());
  if (!(await hasVerifiedTotp())) return go('/auth/mfa/enroll/');
})();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit) || submit.disabled) return;
  setFormError(null);
  setBusy(submit, true, 'auth.mfa.challenge.submitting', 'auth.mfa.challenge.submit');
  const res = await verifyTotp(digits());
  setBusy(submit, false, 'auth.mfa.challenge.submitting', 'auth.mfa.challenge.submit');
  if (res.ok) return go(takeNext());
  if (res.messageKey === 'auth.error.sessionEnded') return go('/auth/login/');
  fails += 1;
  setFieldError(code, res.messageKey);
  if (res.messageKey === 'auth.mfa.error.invalid' && fails >= 3) {
    $('#code-error').textContent = `${t('auth.mfa.error.invalid')} ${t('auth.mfa.error.clock')}`;
  }
  if (res.messageKey === 'auth.mfa.error.rateLimited') { code.disabled = true; sync(); return; }
  code.focus();
  code.select();
});

$('#logout').addEventListener('click', async () => {
  await logOut('local');
  go('/');
});
