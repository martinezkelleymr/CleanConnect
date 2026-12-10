// Hours tab: seven days, add hours in a sheet (<dialog>), remove with undo. Every save is immediate.
import { t } from '../i18n';
import { clear, h, tx } from '../pages/_mk';
import { minuteLabel, weekdayName } from '../booking/time';
import { addAvailability, listAvailability, removeAvailability } from './api';
import { availSteps, blockOrderOk, blocksForDay, canOfferSameWeekdays, isShortBlock, MAX_AVAIL_BLOCKS, PRESETS, type AvailRow } from './state';
import type { ProCtx } from './ctx';
import { messageKeyFor, errorWord } from '../booking/errors';

let rows: AvailRow[] = [];
let panelEl: HTMLElement;
let ctxRef: ProCtx;

const range = (r: { start_min: number; end_min: number }): string => t('avail.range', { start: minuteLabel(r.start_min), end: minuteLabel(r.end_min % 1440) });

export async function mountHours(panel: HTMLElement, ctx: ProCtx): Promise<void> {
  panelEl = panel;
  ctxRef = ctx;
  clear(panel);
  panel.append(h('h2', { tabindex: '-1', text: t('avail.title') }), h('p', { text: t('avail.lead') }), h('p', { role: 'status', text: t('pro.loading') }));
  const res = await listAvailability();
  if (!res.ok) {
    clear(panel);
    const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') });
    retry.addEventListener('click', () => void mountHours(panel, ctx));
    panel.append(h('p', { class: 'alert alert--error', role: 'alert', text: t('avail.error.load') }), retry);
    return;
  }
  rows = res.data;
  paint();
}

function paint(): void {
  clear(panelEl);
  panelEl.append(h('h2', { text: t('avail.title') }), h('p', { text: t('avail.lead') }));
  if (rows.length === 0) panelEl.append(h('p', { class: 'alert alert--info', text: t('avail.editor.empty') }));
  const ul = h('ul', { class: 'booking-list' });
  for (let d = 1; d <= 7; d++) {
    const li = h('li', { class: 'card stack' }, h('h3', { text: weekdayName(d) }));
    const blocks = blocksForDay(rows, d);
    if (!blocks.length) li.append(h('p', { text: t('avail.none') }));
    for (const b of blocks) {
      const rm = h('button', { type: 'button', class: 'btn btn--secondary', text: t('avail.remove'), 'aria-label': t('avail.remove.label', { day: weekdayName(d), range: range(b) }) });
      rm.addEventListener('click', () => void remove(b, d));
      li.append(h('div', { class: 'cluster' }, h('span', { text: range(b) }), rm));
    }
    const add = h('button', { type: 'button', class: 'btn btn--secondary', 'data-add': String(d), 'aria-label': t('avail.add.for', { day: weekdayName(d) }), text: t('avail.add') });
    add.addEventListener('click', () => { if (ctxRef.offline()) { ctxRef.say('pro.err.offline'); return; } openSheet(d); });
    li.append(add);
    ul.append(li);
  }
  panelEl.append(ul);
}

function fail(key: string, day?: number): string { return t(key, day ? { day: weekdayName(day) } : undefined); }

async function remove(b: AvailRow, day: number): Promise<void> {
  if (ctxRef.offline()) { ctxRef.say('pro.err.offline'); return; }
  const r = await removeAvailability(b.id);
  if (!r.ok) { ctxRef.say(r.messageKey); return; }
  rows = rows.filter((x) => x.id !== b.id);
  paint();
  panelEl.querySelector<HTMLElement>(`[data-add="${day}"]`)?.focus();
  ctxRef.say('avail.removed');
  toast(b, day);
  void ctxRef.refreshStatus();
}

function toast(b: AvailRow, day: number): void {
  document.getElementById('undo-toast')?.remove();
  const undo = h('button', { type: 'button', class: 'btn btn--secondary', text: t('avail.undo') });
  const box = h('div', { id: 'undo-toast', class: 'alert alert--info', role: 'status' }, h('span', { text: `${t('avail.removed')} ` }), undo);
  undo.addEventListener('click', async () => {
    box.remove();
    const r = await addAvailability([{ weekday: b.weekday, start_min: b.start_min, end_min: b.end_min }]);
    if (!r.ok) { ctxRef.say(r.messageKey); return; }
    rows = [...rows, ...r.data];
    paint();
    panelEl.querySelector<HTMLElement>(`[data-add="${day}"]`)?.focus();
    void ctxRef.refreshStatus();
  });
  panelEl.prepend(box);
}

function openSheet(day: number): void {
  const dlg = document.getElementById('hours-dlg') as HTMLDialogElement;
  clear(dlg);
  const steps = availSteps();
  const sel = (id: string, v: number): HTMLSelectElement => {
    const s = h('select', { id, class: 'input' }, ...steps.map((m) => h('option', { value: String(m), text: minuteLabel(m) })));
    s.value = String(v);
    return s;
  };
  const from = sel('h-from', 9 * 60);
  const to = sel('h-to', 17 * 60);
  const err = h('p', { class: 'alert alert--error', role: 'alert', hidden: true });
  const hint = h('p', { class: 'field__hint', role: 'status', 'aria-live': 'polite' });
  const presets = PRESETS.map((p) => {
    const b = h('button', { type: 'button', class: 'btn btn--secondary', 'aria-pressed': 'false', text: `${t(p.key)} ${t('avail.range', { start: minuteLabel(p.start), end: minuteLabel(p.end) })}` });
    b.addEventListener('click', () => { from.value = String(p.start); to.value = String(p.end); presets.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); upd(); });
    return b;
  });
  const same = canOfferSameWeekdays(rows, day);
  const sameBox = h('input', { type: 'checkbox', id: 'h-same' });
  const upd = (): void => { hint.textContent = isShortBlock(Number(from.value), Number(to.value)) ? t('avail.hint.short') : ''; };
  from.addEventListener('change', upd); to.addEventListener('change', upd);
  const save = h('button', { type: 'submit', class: 'btn btn--primary', text: t('avail.sheet.save') });
  const cancel = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.cancel') });
  cancel.addEventListener('click', () => dlg.close());
  const title = h('h2', { id: 'hours-title', class: 'dialog__title', tabindex: '-1', text: t('avail.sheet.title', { day: weekdayName(day) }) });
  const form = h('form', { method: 'post', class: 'stack', novalidate: true },
    title,
    h('fieldset', { class: 'stack' }, h('legend', { text: t('avail.sheet.presets') }), h('div', { class: 'cluster' }, ...presets)),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'h-from', text: t('avail.sheet.start') }), from),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'h-to', text: t('avail.sheet.end') }), to),
    hint,
    ...(same ? [h('label', { class: 'choice', for: 'h-same' }, sameBox, h('span', { class: 'choice__text', text: t('avail.sameWeekdays') }))] : []),
    err,
    h('div', { class: 'dialog__actions' }, cancel, save));
  dlg.append(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const s = Number(from.value); const en = Number(to.value);
    if (!blockOrderOk(s, en)) { err.textContent = t('avail.error.order'); err.hidden = false; return; }
    if (rows.length + (sameBox.checked ? 5 : 1) > MAX_AVAIL_BLOCKS) { err.textContent = t('avail.error.limit'); err.hidden = false; return; }
    save.setAttribute('aria-busy', 'true'); save.textContent = t('avail.saving');
    const days = sameBox.checked ? [1, 2, 3, 4, 5] : [day];
    const r = await addAvailability(days.map((d) => ({ weekday: d, start_min: s, end_min: en })));
    save.removeAttribute('aria-busy'); save.textContent = t('avail.sheet.save');
    if (!r.ok) {
      const w = errorWord({ message: r.word ?? '' });
      err.textContent = w === 'availability_overlap' ? fail('avail.error.overlap', day) : tx(messageKeyFor('hours', r.word ?? 'unknown'));
      err.hidden = false;
      return;
    }
    rows = [...rows, ...r.data];
    dlg.close();
    paint();
    panelEl.querySelector<HTMLElement>(`[data-add="${day}"]`)?.focus();
    ctxRef.say('avail.saved');
    void ctxRef.refreshStatus();
  });
  dlg.showModal();
  title.focus();
}
