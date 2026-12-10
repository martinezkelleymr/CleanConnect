import '../main';
import { getSessionUser } from '../auth/flows';
import { enrollTotp, hasVerifiedTotp, verifyTotp } from '../auth/mfa';
import { takeNext } from '../auth/next';
import { $, go, isBusy, setBusy, setFieldError, setFormError, setStatus } from './_ui';

const form = $<HTMLFormElement>('#mfa-form');
const code = $<HTMLInputElement>('#code');
const submit = $<HTMLButtonElement>('#submit');
const loading = $('#enroll-loading');
const errBox = $('#enroll-error');
let factorId = '';
let secret = '';

const digits = (): string => code.value.replace(/\s+/g, '');
const sync = (): void => { submit.disabled = !/^[0-9]{6}$/.test(digits()) || code.disabled || !factorId; };
code.addEventListener('input', sync);

async function start(): Promise<void> {
  errBox.hidden = true;
  loading.hidden = false;
  const user = await getSessionUser();
  if (!user) {
    loading.hidden = true;
    // Not signed in (or sign-in not configured): the banner or Log in explains.
    errBox.hidden = false;
    return;
  }
  if (await hasVerifiedTotp()) return go('/auth/mfa/');
  const res = await enrollTotp();
  loading.hidden = true;
  if (!res.ok) {
    errBox.hidden = false;
    return;
  }
  factorId = res.data.factorId;
  secret = res.data.secret;
  // The SVG goes in an <img> data URL: scripts in it can never run, and the alt text stays ours.
  $<HTMLImageElement>('#qr').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(res.data.qrSvg);
  $('#secret').textContent = secret.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
  const open = $<HTMLAnchorElement>('#open-app');
  if (res.data.uri.startsWith('otpauth://')) { open.href = res.data.uri; open.hidden = false; }
  form.hidden = false;
  sync();
}
void start();
$('#enroll-retry').addEventListener('click', () => { void start(); });

$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(secret);
    setStatus('auth.mfa.enroll.key.copied');
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('#secret'));
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit) || submit.disabled) return;
  setFormError(null);
  setBusy(submit, true, 'auth.mfa.challenge.submitting', 'auth.mfa.enroll.submit');
  const res = await verifyTotp(digits(), factorId);
  setBusy(submit, false, 'auth.mfa.challenge.submitting', 'auth.mfa.enroll.submit');
  if (res.ok) {
    secret = '';
    $('#secret').textContent = '';
    setStatus('auth.mfa.enroll.done');
    window.setTimeout(() => go(takeNext()), 900);
    return;
  }
  if (res.messageKey === 'auth.error.sessionEnded') return go('/auth/login/');
  setFieldError(code, res.messageKey);
  if (res.messageKey === 'auth.mfa.error.rateLimited') { code.disabled = true; sync(); return; }
  code.focus();
  code.select();
});

