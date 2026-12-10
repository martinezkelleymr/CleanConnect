import '../main';
import { onLocaleChange } from '../main';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import {
  addProperty, createBooking, getPrices, getQuote, listProperties,
  type NewProperty, type Property, type ServicePrice,
} from '../booking/api';
import { isServiceZip, localDate, money, when, wallClockToInstant } from '../booking/format';
import { $, go, isBusy, setBusy, setFieldError, setFormError, showPanel, t } from './_ui';
import { assignPro, getPublicPro, isZipServed, listAvailablePros, paymentsEnabled, type AvailablePro } from '../booking/market';
import { openRequestCap } from '../booking/errors';
import { hhmmToMinutes, isMorning, minuteLabel, startTimes } from '../booking/time';
import { isUuid } from '../booking/text';
import { clear, h, proFactLines, ratingEl, serviceName, setFlash } from './_mk';

const NEW = '__new__';
const form = $<HTMLFormElement>('#book-form');
const propSel = $<HTMLSelectElement>('#property');
const pickWrap = $('#place-pick');
const newWrap = $('#new-place');
const address = $<HTMLInputElement>('#address');
const zip = $<HTMLInputElement>('#zip');
const kind = $<HTMLSelectElement>('#kind');
const beds = $<HTMLSelectElement>('#beds');
const baths = $<HTMLSelectElement>('#baths');
const servicesBox = $('#services');
const addonsBox = $('#addons');
const date = $<HTMLInputElement>('#date');
const time = $<HTMLSelectElement>('#time');
const submit = $<HTMLButtonElement>('#submit');
const proForm = $<HTMLFormElement>('#pro-form');
const stepDetails = $('#step-details');
const sendBtn = $<HTMLButtonElement>('#send');
const params = new URLSearchParams(location.search);
const wantedPro = isUuid(params.get('pro')) ? params.get('pro')! : null;
const priceStatus = $('#price-status');

let properties: Property[] = [];
let prices: ServicePrice[] = [];

function option(value: string, text: string, i18n?: string): HTMLOptionElement {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  if (i18n) o.dataset.i18n = i18n;
  return o;
}

/** 15-minute starts, 8:00 AM to 4:00 PM, grouped Morning / Afternoon, labelled in the page language. */
function fillTimes(): void {
  const keep = time.value || '09:00';
  time.replaceChildren();
  const morning = h('optgroup', { label: t('avail.block.morning') });
  const afternoon = h('optgroup', { label: t('avail.block.afternoon') });
  for (const v of startTimes()) {
    const m = hhmmToMinutes(v);
    (isMorning(m) ? morning : afternoon).append(option(v, minuteLabel(m)));
  }
  time.append(morning, afternoon);
  time.value = keep;
}

function fillStatic(): void {
  for (let i = 0; i <= 8; i++) beds.append(option(String(i), i === 0 ? t('book.place.studio') : String(i), i === 0 ? 'book.place.studio' : undefined));
  for (const b of ['1', '1.5', '2', '2.5', '3', '3.5', '4', '5', '6']) baths.append(option(b, b));
  beds.value = '2';
  baths.value = '2';
  fillTimes();
  time.value = '09:00';
  date.min = localDate(1);
  date.max = localDate(365);
  date.value = localDate(2);
}

function propertyLabel(p: Property): string {
  return [p.address_line, p.zip].filter(Boolean).join(', ') || t('book.place.unnamed');
}

function renderProperties(): void {
  propSel.replaceChildren();
  for (const p of properties) propSel.append(option(p.id, propertyLabel(p)));
  propSel.append(option(NEW, t('book.place.addNew'), 'book.place.addNew'));
  pickWrap.hidden = properties.length === 0;
  propSel.value = properties[0]?.id ?? NEW;
  syncPlace();
}

function selectedProperty(): Property | undefined {
  return properties.find((p) => p.id === propSel.value);
}

function syncPlace(): void {
  const p = selectedProperty();
  newWrap.hidden = Boolean(p);
  if (p) {
    if (p.beds != null) beds.value = String(p.beds);
    if (p.baths != null) baths.value = String(Number(p.baths));
  }
  // Size comes from the saved place (the server reads it from there), so it is fixed once a place is saved.
  beds.disabled = Boolean(p);
  baths.disabled = Boolean(p);
}

function choice(type: 'radio' | 'checkbox', name: string, sp: ServicePrice, checked: boolean): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'choice';
  const input = document.createElement('input');
  input.type = type;
  input.name = name;
  input.value = sp.code;
  input.checked = checked;
  const text = document.createElement('span');
  text.className = 'choice__text';
  const title = document.createElement('span');
  title.className = 'choice__title';
  title.dataset.i18n = `service.${sp.code}`;
  title.textContent = t(`service.${sp.code}`);
  const sub = document.createElement('span');
  sub.className = 'field__hint';
  sub.dataset.code = sp.code;
  text.append(title, sub);
  label.append(input, text);
  return label;
}

function renderPriceHints(): void {
  for (const sp of prices) {
    const el = document.querySelector<HTMLElement>(`[data-code="${sp.code}"]`);
    if (!el) continue;
    el.textContent = sp.kind === 'service'
      ? `${t(`service.${sp.code}.desc`)} ${t('book.service.from', { price: money(sp.price_cents) })}`
      : `+${money(sp.price_cents)}`;
  }
}

function renderServices(): void {
  servicesBox.replaceChildren();
  addonsBox.replaceChildren();
  const services = prices.filter((p) => p.kind === 'service');
  services.forEach((sp, i) => servicesBox.append(choice('radio', 'service', sp, i === 0)));
  prices.filter((p) => p.kind === 'addon').forEach((sp) => addonsBox.append(choice('checkbox', 'addon', sp, false)));
  addonsBox.closest('fieldset')!.hidden = addonsBox.childElementCount === 0;
  $('#test-prices').hidden = !prices.some((p) => p.is_test_value);
  renderPriceHints();
}

const selectedService = (): string =>
  form.querySelector<HTMLInputElement>('input[name="service"]:checked')?.value ?? '';
const selectedAddons = (): string[] =>
  Array.from(form.querySelectorAll<HTMLInputElement>('input[name="addon"]:checked')).map((i) => i.value);

let quoteSeq = 0;
async function refreshQuote(): Promise<void> {
  const seq = ++quoteSeq;
  const service = selectedService();
  if (!service) return;
  priceStatus.textContent = t('book.price.updating');
  const res = await getQuote(service, Number(beds.value), Number(baths.value), selectedAddons());
  if (seq !== quoteSeq) return;
  const priceError = $('#price-error');
  if (!res.ok) {
    priceStatus.textContent = '';
    priceError.textContent = t(res.messageKey);
    priceError.hidden = false;
    return;
  }
  priceError.hidden = true;
  $('#p-price').textContent = money(res.data.price_cents);
  $('#p-fee').textContent = money(res.data.booking_fee_cents);
  $('#p-total').textContent = money(res.data.total_cents);
  total = res.data.total_cents;
  priceStatus.textContent = t('book.price.updated', { total: money(res.data.total_cents) });
}

function validate(): { place?: NewProperty; at: Date } | null {
  let ok = true;
  let place: NewProperty | undefined;
  if (!selectedProperty()) {
    const a = address.value.trim();
    const z = zip.value.trim();
    if (a.length < 5) { setFieldError(address, 'book.error.address'); ok = false; } else setFieldError(address, null);
    if (!/^\d{5}$/.test(z)) { setFieldError(zip, 'book.error.zip'); ok = false; }
    else if (!isServiceZip(z)) { setFieldError(zip, 'book.error.zipArea'); ok = false; }
    else setFieldError(zip, null);
    place = { kind: kind.value as NewProperty['kind'], address_line: a, zip: z, beds: Number(beds.value), baths: Number(baths.value) };
  }
  const at = wallClockToInstant(date.value, time.value);
  if (!at || date.value < localDate(1)) { setFieldError(date, 'book.error.date'); ok = false; } else setFieldError(date, null);
  if (!ok || !at) {
    form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    return null;
  }
  return { place, at };
}

form.addEventListener('change', (e) => {
  const target = e.target as HTMLElement;
  if (target === propSel) syncPlace();
  if (target === date || target === time || target === address || target === zip || target === kind) return;
  void refreshQuote();
});

// ---------- step 1: save the place (after the ZIP check), then fetch the free pros ----------
interface Draft { propertyId: string; service: string; addons: string[]; at: Date; zip: string; label: string; totalCents: number | null }
let draft: Draft | null = null;
let total: number | null = null;
let pros: AvailablePro[] = [];
const progress = (n: number): string => t('book.step.progress', { current: n, total: 2 });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const v = validate();
  if (!v) return;
  setBusy(submit, true, 'book.step1.checking', 'book.step1.next');
  try {
    const zipToCheck = v.place?.zip ?? selectedProperty()?.zip ?? '';
    // F13: the ZIP must be in service_areas BEFORE anything is saved.
    if (zipToCheck) {
      const served = await isZipServed(zipToCheck);
      if (!served.ok) { setFormError(served.word === 'network' ? 'book.error.network' : 'book.error.generic'); return; }
      if (!served.data) {
        const err = $('#zip-error');
        err.dataset.i18n = '';
        err.textContent = t('book.error.zipNotServed', { zip: zipToCheck });
        err.hidden = false;
        zip.setAttribute('aria-invalid', 'true');
        zip.focus();
        return;
      }
    }
    let propertyId = selectedProperty()?.id;
    if (!propertyId && v.place) {
      const added = await addProperty(v.place);
      if (!added.ok) return setFormError(added.messageKey);
      properties = [added.data, ...properties];
      renderProperties();
      propertyId = added.data.id;
    }
    if (!propertyId) return setFormError('book.error.generic');
    const label = propertyLabel(properties.find((p) => p.id === propertyId) ?? { id: '', kind: null, address_line: v.place?.address_line ?? null, zip: zipToCheck, beds: null, baths: null });
    draft = { propertyId, service: selectedService(), addons: selectedAddons(), at: v.at, zip: zipToCheck, label, totalCents: total };
    await openStep2();
  } finally {
    setBusy(submit, false, 'book.step1.checking', 'book.step1.next');
  }
});

function showStep(n: 1 | 2): void {
  stepDetails.hidden = n !== 1;
  proForm.hidden = n !== 2;
  $('#progress1').textContent = progress(1);
  $('#progress2').textContent = progress(2);
}

function proRadio(value: string, title: string, body: Node[], checked: boolean): HTMLLabelElement {
  const id = `pro-${value || 'any'}`;
  const input = h('input', { type: 'radio', name: 'pro', value, id, 'aria-describedby': `${id}-d` });
  input.checked = checked;
  const label = h('label', { class: 'choice', for: id });
  label.append(input, h('span', { class: 'choice__text' }, h('span', { class: 'choice__title', text: title }), h('span', { class: 'field__hint', id: `${id}-d` }, ...body)));
  return label;
}

function renderPros(): void {
  const box = $('#pro-list');
  const chosen = proForm.querySelector<HTMLInputElement>('input[name="pro"]:checked')?.value ?? (wantedPro && pros.some((p) => p.pro_id === wantedPro) ? wantedPro : '');
  clear(box);
  box.append(h('legend', { text: t('book.pro.title') }));
  box.append(proRadio('', t('book.pro.any.title'), [document.createTextNode(t('book.pro.any.body'))], chosen === ''));
  for (const p of pros) {
    const body: Node[] = [ratingEl(p.rating, p.reviews_count), ...proFactLines(p).map((l) => h('span', { text: ` ${l}.` }))];
    box.append(proRadio(p.pro_id, p.public_name, body, chosen === p.pro_id));
  }
}

function renderSummary(): void {
  if (!draft) return;
  const box = $('#summary');
  clear(box);
  box.append(
    h('p', { text: draft.label }),
    h('p', { text: `${serviceName(draft.service)} · ${when(draft.at.toISOString())}` }),
    h('p', { text: draft.totalCents !== null ? `${t('book.price.total')}: ${money(draft.totalCents)}` : '' }),
  );
}

async function loadPros(): Promise<void> {
  if (!draft) return;
  const status = $('#pro-status');
  const errBox = $('#pro-error');
  errBox.hidden = true;
  $('#pro-retry').hidden = true;
  status.textContent = t('book.pro.loading');
  const res = await listAvailablePros(draft.propertyId, draft.service, draft.at);
  if (!res.ok) {
    pros = [];
    renderPros();
    status.textContent = '';
    if (res.word === 'invalid_input') {
      errBox.textContent = t('book.pro.error.past');
      errBox.hidden = false;
      $<HTMLButtonElement>('#back').focus();
    } else {
      errBox.textContent = t(res.word === 'rate_limited' ? 'book.error.rateLimited' : 'book.pro.error.load');
      errBox.hidden = false;
      $('#pro-retry').hidden = false;
    }
    return;
  }
  pros = res.data;
  renderPros();
  const pre = wantedPro && pros.find((p) => p.pro_id === wantedPro);
  if (pros.length === 0) status.textContent = t('book.pro.empty');
  else if (pre) status.textContent = t('book.pro.preselected', { name: pre.public_name });
  else if (wantedPro) {
    const known = await getPublicPro(wantedPro);
    status.textContent = known.ok && known.data ? t('book.pro.preselectGone', { name: known.data.public_name }) : t(pros.length === 1 ? 'book.pro.count.one' : 'book.pro.count.many', { count: pros.length });
  }
  else status.textContent = t(pros.length === 1 ? 'book.pro.count.one' : 'book.pro.count.many', { count: pros.length });
}

async function openStep2(): Promise<void> {
  if (!draft) return;
  showStep(2);
  renderSummary();
  pros = [];
  renderPros();
  const heading = $('#pro-title');
  heading.focus();
  await loadPros();
}

$('#back').addEventListener('click', () => { showStep(1); time.focus(); });
$('#pro-retry').addEventListener('click', () => void loadPros());
proForm.addEventListener('change', () => { /* radios only */ });

proForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!draft || isBusy(sendBtn)) return;
  const errBox = $('#pro-error');
  errBox.hidden = true;
  const picked = proForm.querySelector<HTMLInputElement>('input[name="pro"]:checked')?.value ?? '';
  setBusy(sendBtn, true, 'book.submitting', 'book.submit');
  try {
    const res = await createBooking(draft.propertyId, draft.service, draft.at, draft.addons);
    if (!res.ok) {
      if (res.word === 'open_booking_limit') {
        const on = await paymentsEnabled();
        errBox.replaceChildren(document.createTextNode(on === null ? t('bookings.cap.title') : t('book.error.openLimitMax', { max: openRequestCap(on) })), ' ', h('a', { href: '/bookings/', text: t('nav.bookings') }));
      } else if (res.word === 'slot_unavailable') {
        showStep(1);
        setFormError('book.error.slot');
        time.focus();
        return;
      } else if (res.word === 'invalid_input') {
        errBox.textContent = t('book.pro.error.past');
        $<HTMLButtonElement>('#back').focus();
      } else {
        errBox.textContent = t(res.messageKey);
      }
      errBox.hidden = false;
      if (res.word !== 'invalid_input') errBox.focus();
      return;
    }
    const bookingId = res.data.booking_id;
    if (!picked) { setFlash({ key: 'bookings.created' }); return go('/bookings/'); }
    const name = pros.find((p) => p.pro_id === picked)?.public_name ?? '';
    // A failure here never loses the booking: it is already created.
    const a = await assignPro(bookingId, picked);
    if (a.ok) setFlash({ key: 'book.sent.pro', vars: { name } });
    else if (a.word === 'pro_unavailable') setFlash({ key: 'book.sent.unavailable', vars: { name } });
    else setFlash({ key: 'book.sent.assignFailed' });
    go('/bookings/');
  } finally {
    setBusy(sendBtn, false, 'book.submitting', 'book.submit');
  }
});

async function load(): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext(`/book/${location.search}`); return showPanel('signedout'); }
  const [p, pr] = await Promise.all([getPrices(), listProperties()]);
  if (!p.ok || !pr.ok) return showPanel('error');
  prices = p.data;
  properties = pr.data;
  renderServices();
  const wantSvc = params.get('service');
  const radio = wantSvc ? form.querySelector<HTMLInputElement>(`input[name="service"][value="${CSS.escape(wantSvc)}"]`) : null;
  if (radio) radio.checked = true;
  renderProperties();
  showStep(1);
  showPanel('main');
  void refreshQuote();
}

fillStatic();
$('#form-error').tabIndex = -1;
$('#reload').addEventListener('click', () => { showPanel('loading'); void load(); });
onLocaleChange(() => { fillTimes(); renderPriceHints(); void refreshQuote(); if (draft) { renderSummary(); renderPros(); } $('#progress1').textContent = progress(1); $('#progress2').textContent = progress(2); });
load().catch(() => showPanel('error'));
