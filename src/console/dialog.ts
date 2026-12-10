// Confirm dialogs: native <dialog> with showModal() (focus trap, Esc, inert page). Cancel has default focus (HIG).
// Under 40rem .sheet docks it to the bottom. The confirm button shows a busy label and the dialog stays open until
// the server answers, so a double click cannot act twice (the server is idempotent as well).
// No <form method="dialog">: the console CSP has form-action 'none', so buttons are plain type="button".
import { t } from '../i18n/index';
import { el, nextId } from './dom';

export interface ConfirmOptions {
  title: string;
  body: string;
  action: string;
  busyLabel?: string;
  danger?: boolean;
}

/**
 * Opens the dialog. `onConfirm` runs with the dialog open and busy; when it resolves the dialog closes. Focus goes back
 * to the opener unless `onConfirm` returned an element to focus instead (a success title, an error line).
 */
export function confirmDialog(opener: HTMLElement | null, o: ConfirmOptions, onConfirm: () => Promise<HTMLElement | null | void>): void {
  const titleId = nextId('dlg-title');
  const bodyId = nextId('dlg-body');
  const cancel = el('button', { class: 'btn btn--secondary', type: 'button', autofocus: true }, t('console.cancel'));
  const ok = el('button', { class: o.danger ? 'btn btn--danger' : 'btn btn--primary', type: 'button' }, o.action);
  const dialog = el('dialog', { class: 'dialog', 'aria-labelledby': titleId, 'aria-describedby': bodyId },
    el('h2', { class: 'dialog__title', id: titleId }, o.title),
    el('div', { class: 'dialog__body', id: bodyId }, el('p', {}, o.body)),
    el('div', { class: 'dialog__actions' }, cancel, ok));
  if (typeof matchMedia === 'function' && matchMedia('(max-width: 39.99rem)').matches) dialog.classList.add('sheet');

  let busy = false;
  let focusAfter: HTMLElement | null = opener;
  dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (focusAfter && focusAfter.isConnected) focusAfter.focus();
  });
  cancel.addEventListener('click', () => { if (!busy) dialog.close('cancel'); });
  ok.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    ok.disabled = true;
    cancel.disabled = true;
    ok.setAttribute('aria-busy', 'true');
    if (o.busyLabel) ok.textContent = o.busyLabel;
    try {
      const next = await onConfirm();
      if (next) focusAfter = next;
    } finally {
      busy = false;
      if (dialog.open) dialog.close('ok');
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
}
