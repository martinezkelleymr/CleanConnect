import '../main';
import { onLocaleChange } from '../main';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import { cancelBooking, listBookings, type Booking } from '../booking/api';
import { money, when } from '../booking/format';
import { $, FLASH, setStatus, showPanel, t } from './_ui';

const list = $<HTMLUListElement>('#list');
const dialog = $<HTMLDialogElement>('#confirm-cancel');
let bookings: Booking[] = [];
let pendingCancel: string | null = null;

const CANCELLABLE = new Set(['requested', 'accepted']);

function row(b: Booking): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'card stack booking';
  const head = document.createElement('div');
  head.className = 'booking__head';
  const h = document.createElement('h2');
  h.className = 'booking__title';
  h.textContent = t(`service.${b.service}`);
  const badge = document.createElement('span');
  badge.className = `badge badge--${b.status}`;
  badge.textContent = t(`bookings.status.${b.status}`);
  head.append(h, badge);

  const dl = document.createElement('dl');
  dl.className = 'price-summary';
  const item = (k: string, v: string): void => {
    const d = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = t(k);
    const dd = document.createElement('dd');
    dd.textContent = v;
    d.append(dt, dd);
    dl.append(d);
  };
  item('bookings.when', when(b.scheduled_at));
  item('bookings.where', [b.property?.address_line, b.property?.zip].filter(Boolean).join(', ') || '-');
  if (b.addons.length) item('bookings.extras', b.addons.map((a) => t(`service.${a}`)).join(', '));
  item('book.price.total', money(b.total_cents));
  li.append(head, dl);

  if (CANCELLABLE.has(b.status)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--secondary';
    btn.textContent = t('bookings.cancel.action');
    btn.addEventListener('click', () => { pendingCancel = b.id; dialog.showModal(); });
    li.append(btn);
  }
  return li;
}

function render(): void {
  list.replaceChildren(...bookings.map(row));
}

async function load(): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext('/bookings/'); return showPanel('signedout'); }
  const res = await listBookings();
  if (!res.ok) return showPanel('error');
  bookings = res.data;
  if (bookings.length === 0) return showPanel('empty');
  render();
  showPanel('main');
}

try {
  const key = sessionStorage.getItem(FLASH);
  if (key) {
    sessionStorage.removeItem(FLASH);
    const el = $('#flash');
    el.dataset.i18n = key;
    el.textContent = t(key);
    el.hidden = false;
  }
} catch { /* ignore */ }

$('#reload').addEventListener('click', () => { showPanel('loading'); void load(); });
$('#cc-keep').addEventListener('click', () => { pendingCancel = null; dialog.close(); });
$('#cc-confirm').addEventListener('click', async () => {
  const id = pendingCancel;
  dialog.close();
  pendingCancel = null;
  if (!id) return;
  const res = await cancelBooking(id);
  if (!res.ok) return setStatus(res.messageKey);
  await load();
  setStatus('bookings.cancel.done');
});
onLocaleChange(() => { if (bookings.length) render(); });
load().catch(() => showPanel('error'));
