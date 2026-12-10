import '../main';
import { onLocaleChange } from '../main';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import {
  addProperty, createBooking, getPrices, getQuote, listProperties,
  type NewProperty, type Property, type ServicePrice,
} from '../booking/api';
import { isServiceZip, localDate, money, wallClockToInstant } from '../booking/format';
import { $, FLASH, go, isBusy, setBusy, setFieldError, setFormError, showPanel, t } from './_ui';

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

function fillStatic(): void {
  for (let i = 0; i <= 8; i++) beds.append(option(String(i), i === 0 ? t('book.place.studio') : String(i), i === 0 ? 'book.place.studio' : undefined));
  for (const b of ['1', '1.5', '2', '2.5', '3', '3.5', '4', '5', '6']) baths.append(option(b, b));
  beds.value = '2';
  baths.value = '2';
  for (let h = 8; h <= 16; h++) {
    for (const m of ['00', '30']) {
      if (h === 16 && m === '30') continue;
      const v = `${String(h).padStart(2, '0')}:${m}`;
      const label = new Date(Date.UTC(2000, 0, 1, h, +m)).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
      time.append(option(v, label));
    }
  }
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

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isBusy(submit)) return;
  setFormError(null);
  const v = validate();
  if (!v) return;
  setBusy(submit, true, 'book.submitting', 'book.submit');
  try {
    let propertyId = selectedProperty()?.id;
    if (!propertyId && v.place) {
      const added = await addProperty(v.place);
      if (!added.ok) return setFormError(added.messageKey);
      properties = [added.data, ...properties];
      renderProperties();
      propertyId = added.data.id;
    }
    if (!propertyId) return setFormError('book.error.generic');
    const res = await createBooking(propertyId, selectedService(), v.at, selectedAddons());
    if (!res.ok) {
      setFormError(res.messageKey);
      $('#form-error').focus();
      return;
    }
    try { sessionStorage.setItem(FLASH, 'bookings.created'); } catch { /* ignore */ }
    go('/bookings/');
  } finally {
    setBusy(submit, false, 'book.submitting', 'book.submit');
  }
});

async function load(): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext('/book/'); return showPanel('signedout'); }
  const [p, pr] = await Promise.all([getPrices(), listProperties()]);
  if (!p.ok || !pr.ok) return showPanel('error');
  prices = p.data;
  properties = pr.data;
  renderServices();
  renderProperties();
  showPanel('main');
  void refreshQuote();
}

fillStatic();
$('#form-error').tabIndex = -1;
$('#reload').addEventListener('click', () => { showPanel('loading'); void load(); });
onLocaleChange(() => { renderPriceHints(); void refreshQuote(); });
load().catch(() => showPanel('error'));
