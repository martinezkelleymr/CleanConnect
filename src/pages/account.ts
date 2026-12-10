import '../main';
import { getProfile, getSessionUser, logOut, updateProfile } from '../auth/flows';
import { saveNext } from '../auth/next';
import { t } from '../i18n';
import { $, FLASH, go, isBusy, setBusy, setStatus, showPanel } from './_ui';

const dialog = $<HTMLDialogElement>('#confirm-all');
const logoutAll = $<HTMLButtonElement>('#logout-all');
const hint = $('#logout-all-hint');

function syncOffline(): void {
  const offline = !navigator.onLine;
  logoutAll.disabled = offline;
  const key = offline ? 'auth.logoutAll.offline' : 'account.logoutAll.hint';
  hint.dataset.i18n = key;
  hint.textContent = t(key);
}
window.addEventListener('online', syncOffline);
window.addEventListener('offline', syncOffline);
syncOffline();

async function load(): Promise<void> {
  try {
    const user = await getSessionUser();
    if (!user) { saveNext('/account/'); return showPanel('signedout'); }
    const profile = await getProfile();
    $('#acc-email').textContent = user.email;
    $<HTMLInputElement>('#acc-name').value = profile?.display_name ?? '';
    showPanel('main');
  } catch {
    showPanel('error');
  }
}
void load();
// Back/forward cache must never show a private page after log out.
window.addEventListener('pageshow', (e) => { if (e.persisted) void load(); });
$('#reload').addEventListener('click', () => { showPanel('loading'); void load(); });

$('#logout').addEventListener('click', async () => {
  const offline = !navigator.onLine;
  await logOut('local');
  try { sessionStorage.setItem(FLASH, offline ? 'auth.logout.offline' : 'auth.logout.done'); } catch { /* ignore */ }
  go('/');
});

logoutAll.addEventListener('click', () => { if (!logoutAll.disabled) dialog.showModal(); });
$('#ca-cancel').addEventListener('click', () => dialog.close());
$('#ca-confirm').addEventListener('click', async () => {
  const res = await logOut('global');
  dialog.close();
  if (!res.ok) return setStatus(res.messageKey);
  try { sessionStorage.setItem(FLASH, 'auth.logoutAll.done'); } catch { /* ignore */ }
  go('/');
});

const saveBtn = $<HTMLButtonElement>('#profile-save');
$<HTMLFormElement>('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(saveBtn)) return;
  setBusy(saveBtn, true, 'account.saving', 'account.save');
  const res = await updateProfile({ display_name: $<HTMLInputElement>('#acc-name').value });
  setBusy(saveBtn, false, 'account.saving', 'account.save');
  setStatus(res.ok ? 'account.saved' : res.messageKey, undefined, $('#profile-status'));
});
