import '../main';
import { onLocaleChange } from '../main';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import { cancelBooking, listBookings, type Booking } from '../booking/api';
import { money, when } from '../booking/format';
import { assignPro, unassignPro, listAvailablePros, paymentsEnabled, type AvailablePro } from '../booking/market';
import { CANCELLABLE, CAN_CHOOSE, countOpen, deriveBookingState, liveNote, sortBookings, type BookingState } from '../booking/state';
import { openRequestCap } from '../booking/errors';
import { $, setStatus, showPanel, t } from './_ui';
import { announce, clear, h, langNames, proFactLines, ratingEl, serviceName, takeFlash, tx, watchOnline } from './_mk';

const list = $<HTMLUListElement>('#list');
const dialog = $<HTMLDialogElement>('#confirm-cancel');
const chooseDlg = $<HTMLDialogElement>('#choose');
const statusEl = $('[data-status]');
let bookings: Booking[] = [];
let states = new Map<string, BookingState>();
let pendingCancel: string | null = null;
let cap: number | null = null;
let isOffline: () => boolean = () => false;
let lastLoad = 0;
// Bookings that hit assignment_limit this visit: the card shows "Finding a pro" and offers no more choosing.
const limitHit = new Set<string>();

const nameOf = (id: string): string => bookings.find((b) => b.id === id)?.pro?.public_name ?? '';
const stateOf = (b: Booking): BookingState => deriveBookingState(b, new Date());

function action(label: string, cls: string, fid: string, onClick: () => void): HTMLButtonElement {
  const b = h('button', { type: 'button', class: `btn ${cls}`, 'data-fid': fid, text: label });
  b.addEventListener('click', () => { if (isOffline()) { b.setAttribute('aria-disabled', 'true'); setStatus('bookings.error.offline'); return; } onClick(); });
  if (isOffline()) b.setAttribute('aria-disabled', 'true');
  return b;
}

function proCard(b: Booking): HTMLElement | null {
  const p = b.pro;
  if (!p || !p.public_name) return null;
  const nameEl = p.active ? h('a', { href: `/pros/?id=${b.pro_id}`, text: p.public_name }) : document.createTextNode(p.public_name);
  const langs = langNames(p.languages);
  return h('div', { class: 'stack' },
    h('p', { class: 'field__hint', text: t('bookings.pro.title') }),
    h('p', {}, nameEl, ' ', ratingEl(p.rating === null ? null : Number(p.rating), p.reviews_count)),
    h('p', { class: 'field__hint', text: [t('pros.card.jobs', { count: p.jobs_completed }), langs && t('pros.card.languages', { languages: langs })].filter(Boolean).join(' · ') }));
}

function row(b: Booking): HTMLLIElement {
  const st = stateOf(b);
  const limited = limitHit.has(b.id) && (st === 'pending' || st === 'pending_slow');
  const name = b.pro?.public_name ?? '';
  const li = h('li', { class: 'card stack booking', 'data-bid': b.id });
  const badgeKey = limited ? 'bookings.badge.unassigned' : { unassigned: 'bookings.badge.unassigned', declined: 'bookings.badge.unassigned', pending: 'bookings.badge.pending', pending_slow: 'bookings.badge.pending' }[st as string] ?? `bookings.status.${st}`;
  const title = h('h2', { class: 'booking__title', tabindex: '-1', 'data-fid': `h:${b.id}`, text: `${serviceName(b.service)}` });
  li.append(h('div', { class: 'booking__head' }, title, h('span', { class: `badge badge--${st === 'pending' || st === 'pending_slow' || st === 'unassigned' || st === 'declined' ? 'requested' : st}`, text: t(badgeKey) })));

  const dl = h('dl', { class: 'price-summary' });
  const item = (k: string, v: string): void => { dl.append(h('div', {}, h('dt', { text: t(k) }), h('dd', { text: v }))); };
  item('bookings.when', when(b.scheduled_at));
  item('bookings.where', [b.property?.address_line, b.property?.zip].filter(Boolean).join(', ') || '-');
  if (b.addons.length) item('bookings.extras', b.addons.map(serviceName).join(', '));
  item('book.price.total', money(b.total_cents));
  li.append(dl);

  const bodyKey: Record<string, [string, Record<string, string>] | undefined> = {
    unassigned: ['bookings.state.unassigned.body', {}],
    declined: ['bookings.state.unassigned.body', {}],
    pending: ['bookings.state.pending.body', { name, when: b.pro_assigned_at ? when(b.pro_assigned_at) : '' }],
    pending_slow: ['bookings.state.pending.slow', { name }],
    accepted: ['bookings.state.accepted.body', { name }],
    in_progress: ['bookings.state.started.body', { name }],
    completed: ['bookings.state.completed.body', { name }],
    expired: ['bookings.state.expired.body', {}],
  };
  if (st === 'declined') li.append(h('p', { class: 'alert alert--info', role: 'status', text: t('booking.pro.declined') }));
  const body = bodyKey[st];
  if (body) li.append(h('p', { text: t(body[0], body[1]) }));
  if (st === 'accepted') li.append(h('p', { class: 'field__hint', text: t('bookings.state.accepted.privacy', { name }) }), h('p', { class: 'field__hint', text: t('bookings.state.accepted.change') }));
  if (st === 'pending' || st === 'pending_slow' || st === 'accepted' || st === 'in_progress' || st === 'completed') { const pc = proCard(b); if (pc) li.append(pc); }

  const actions = h('div', { class: 'cluster' });
  const choose = (): void => void openChoose(b);
  if (st === 'unassigned') actions.append(action(t('bookings.action.choose'), 'btn--primary', `c:${b.id}`, choose));
  if (st === 'declined') actions.append(action(t('booking.pro.declined.action'), 'btn--primary', `c:${b.id}`, choose));
  if (st === 'pending' && !limited) actions.append(action(t('bookings.action.another'), 'btn--secondary', `c:${b.id}`, choose));
  if (st === 'pending_slow' && !limited) actions.append(action(t('bookings.action.another'), 'btn--primary', `c:${b.id}`, choose));
  if (st === 'completed' && b.pro_id && b.pro?.active) actions.append(h('a', { class: 'btn btn--primary', href: `/book/?pro=${b.pro_id}`, text: t('bookings.state.completed.again', { name }) }));
  if (st === 'expired') actions.append(h('a', { class: 'btn btn--primary', href: '/book/', text: t('nav.book') }));
  if (CANCELLABLE.has(st)) actions.append(action(t('bookings.cancel.action'), 'btn--secondary', `x:${b.id}`, () => { pendingCancel = b.id; dialog.showModal(); }));
  if (actions.childElementCount) li.append(actions);
  return li;
}

function render(): void {
  const focusId = (document.activeElement as HTMLElement | null)?.dataset?.fid ?? null;
  const now = new Date();
  bookings = sortBookings(bookings, now);
  states = new Map(bookings.map((b) => [b.id, stateOf(b)]));
  list.replaceChildren(...bookings.map(row));
  if (focusId) {
    const el = list.querySelector<HTMLElement>(`[data-fid="${CSS.escape(focusId)}"]`) ?? (focusId.includes(':') ? list.querySelector<HTMLElement>(`[data-fid="h:${CSS.escape(focusId.split(':')[1] ?? '')}"]`) : null);
    el?.focus();
  }
  const capBox = $('#cap');
  if (cap !== null && countOpen(bookings, now) >= cap) {
    $('#cap-title').textContent = t('bookings.cap.title');
    $('#cap-body').textContent = t('bookings.cap.body', { max: cap });
    capBox.hidden = false;
  } else capBox.hidden = true;
}

async function load(quiet = false): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext('/bookings/'); return showPanel('signedout'); }
  const res = await listBookings();
  if (!res.ok) { if (!quiet) showPanel('error'); return; }
  const prev = states;
  bookings = res.data;
  lastLoad = Date.now();
  if (cap === null) { const on = await paymentsEnabled(); cap = on === null ? null : openRequestCap(on); }
  if (bookings.length === 0) return showPanel('empty');
  render();
  if (quiet) {
    const note = liveNote(prev, states, nameOf);
    if (note) setStatus(note.key, note.name ? { name: note.name } : undefined);
  } else showPanel('main');
}

// ---------- choose a pro ----------
let choosing: Booking | null = null;
let anyOnly = false; // after assignment_limit the sheet offers only Any available pro
const chooseList = $('#choose-list');
const chooseConfirm = $<HTMLButtonElement>('#choose-confirm');
const chooseError = $('#choose-error');

function chooseMsg(key: string | null): void {
  chooseError.hidden = !key;
  chooseError.textContent = key ? tx(key) : '';
}

async function fillChoose(): Promise<void> {
  if (!choosing) return;
  chooseMsg(null);
  $('#choose-retry').hidden = true;
  clear(chooseList);
  chooseList.append(h('legend', { class: 'visually-hidden', text: t('bookings.choose.title') }));
  chooseConfirm.disabled = true;
  $('#choose-lead').textContent = t('bookings.choose.lead', { when: when(choosing.scheduled_at) });
  const res = await listAvailablePros(choosing.property_id, choosing.service, new Date(choosing.scheduled_at), 'assign');
  if (!res.ok) { chooseMsg('book.pro.error.load'); $('#choose-retry').hidden = false; return; }
  const anyId = 'ch-any';
  const anyIn = h('input', { type: 'radio', name: 'choose', value: '', id: anyId, 'aria-describedby': `${anyId}-d` });
  chooseList.append(h('label', { class: 'choice', for: anyId }, anyIn, h('span', { class: 'choice__text' }, h('span', { class: 'choice__title', text: t('book.pro.any.title') }), h('span', { class: 'field__hint', id: `${anyId}-d`, text: t('book.pro.any.body') }))));
  if (res.data.length === 0) { chooseMsg('bookings.choose.empty'); return; }
  if (anyOnly) return;
  res.data.forEach((p: AvailablePro) => {
    const id = `ch-${p.pro_id}`;
    const input = h('input', { type: 'radio', name: 'choose', value: p.pro_id, id, 'aria-describedby': `${id}-d` });
    chooseList.append(h('label', { class: 'choice', for: id }, input, h('span', { class: 'choice__text' }, h('span', { class: 'choice__title', text: p.public_name }), h('span', { class: 'field__hint', id: `${id}-d` }, ratingEl(p.rating, p.reviews_count), ...proFactLines(p).map((l) => h('span', { text: ` ${l}.` }))))));
  });
}

async function openChoose(b: Booking): Promise<void> {
  choosing = b;
  anyOnly = false;
  chooseDlg.showModal();
  $('#choose-title').focus();
  await fillChoose();
}
chooseList.addEventListener('change', () => { chooseConfirm.disabled = !chooseList.querySelector('input:checked'); });
$('#choose-retry').addEventListener('click', () => void fillChoose());
$('#choose-cancel').addEventListener('click', () => chooseDlg.close());
chooseDlg.addEventListener('close', () => { const id = choosing?.id; choosing = null; render(); if (id) (list.querySelector<HTMLElement>(`[data-fid="c:${id}"]`) ?? list.querySelector<HTMLElement>(`[data-fid="h:${id}"]`))?.focus(); });
$('#choose-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = choosing;
  const pick = chooseList.querySelector<HTMLInputElement>('input:checked')?.value;
  if (!b || pick === undefined) return;
  chooseConfirm.setAttribute('aria-busy', 'true');
  if (pick === '') {
    const u = await unassignPro(b.id);
    chooseConfirm.removeAttribute('aria-busy');
    if (!u.ok) {
      chooseMsg(u.messageKey);
      if (u.word === 'invalid_transition' || u.word === 'not_found') { chooseDlg.close(); await load(true); }
      return;
    }
    limitHit.delete(b.id);
    chooseDlg.close();
    await load(true);
    setStatus('bookings.state.unassigned.body');
    return;
  }
  const res = await assignPro(b.id, pick);
  chooseConfirm.removeAttribute('aria-busy');
  if (!res.ok) {
    if (res.word === 'pro_unavailable') { chooseMsg('bookings.error.proUnavailable'); await fillChoose(); chooseMsg('bookings.error.proUnavailable'); return; }
    if (res.word === 'assignment_limit') {
      // Calm message, and the sheet narrows to Any available pro. If the customer leaves it, the card shows
      // "Finding a pro" and no longer offers another choice.
      limitHit.add(b.id);
      anyOnly = true;
      await fillChoose();
      chooseMsg(res.messageKey);
      const el = $('#flash');
      el.textContent = tx(res.messageKey);
      el.hidden = false;
      return;
    }
    chooseMsg(res.messageKey);
    if (res.word === 'invalid_transition' || res.word === 'not_found') { chooseDlg.close(); await load(true); }
    return;
  }
  const name = (chooseList.querySelector<HTMLInputElement>('input:checked')?.closest('label')?.querySelector('.choice__title')?.textContent) ?? '';
  chooseDlg.close();
  await load(true);
  setStatus('bookings.choose.done', { name });
});

// ---------- flash, cancel, refresh ----------
const flash = takeFlash();
if (flash) {
  const el = $('#flash');
  el.textContent = t(flash.key, flash.vars);
  el.hidden = false;
  el.focus();
}

$('#reload').addEventListener('click', () => { showPanel('loading'); void load(); });
$('#cc-keep').addEventListener('click', () => { pendingCancel = null; dialog.close(); });
$('#cc-confirm').addEventListener('click', async () => {
  const id = pendingCancel;
  dialog.close();
  pendingCancel = null;
  if (!id) return;
  const res = await cancelBooking(id);
  if (!res.ok) return setStatus(res.messageKey);
  await load(true);
  setStatus('bookings.cancel.done');
});

isOffline = watchOnline($('#offline-banner'), 'bookings.error.offline', () => { announce(statusEl, 'auth.common.backOnline'); void load(true); });
const refreshIfStale = (): void => { if (document.visibilityState === 'visible' && Date.now() - lastLoad > 10_000 && !isOffline()) void load(true); };
setInterval(() => { if (document.visibilityState === 'visible' && !isOffline() && !chooseDlg.open && !dialog.open) void load(true); }, 30_000);
document.addEventListener('visibilitychange', refreshIfStale);
window.addEventListener('focus', refreshIfStale);
onLocaleChange(() => { if (bookings.length) render(); });
load().catch(() => showPanel('error'));
