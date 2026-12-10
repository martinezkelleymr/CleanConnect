import '../main';
import { t } from '../i18n';
import { $ } from './_ui';
import { clear, h, onLang, serviceName, skeletonAfter, watchOnline } from './_mk';
import { getPrices, type ServicePrice } from '../booking/api';
import { getSupabase } from '../auth/client';
import { money } from '../booking/format';

const ORDER = ['str_turnover', 'standard', 'deep', 'move_out'];
const list = $<HTMLUListElement>('#services');
const addonsBox = $<HTMLUListElement>('#addons');
const addonsSection = $('#addons-section');
const alertBox = $('#alert');
const emptyBox = $('#empty');
const status = $('#status');

let prices: ServicePrice[] = [];
let quotes = new Map<string, number>();

/** "From" price of a studio-or-1-bed, 1-bath home with no extras, from the server's own quote_price. */
async function quoteFrom(code: string): Promise<number | null> {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.rpc('quote_price', { p_service: code, p_beds: 1, p_baths: 1, p_addons: [] });
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row.price_cents === 'number' ? row.price_cents : null;
}

function priceLine(sp: ServicePrice, cents: number | null): HTMLElement {
  if (sp.is_test_value || cents === null) return h('p', { class: 'price-from__label', text: t('svc.price.soon') }); // never a number (U7)
  return h('p', { class: 'price-from' }, h('span', { class: 'price-from__amount', text: t('svc.price.from', { price: money(cents) }) }));
}

function render(): void {
  clear(list); clear(addonsBox);
  const services = prices.filter((p) => p.kind === 'service').sort((a, b) => (ORDER.indexOf(a.code) + 99) % 99 - (ORDER.indexOf(b.code) + 99) % 99);
  for (const sp of services) {
    const title = h('h2', { class: 'service-card__title', id: `svc-${sp.code}`, text: serviceName(sp.code) });
    const cta = h('a', { class: 'btn btn--primary', href: `/book/?service=${encodeURIComponent(sp.code)}`, 'aria-describedby': `svc-${sp.code}`, text: t('svc.cta') });
    list.append(h('li', { class: 'service-card' }, title, h('p', { class: 'service-card__desc', text: t(`service.${sp.code}.desc`) === `service.${sp.code}.desc` ? '' : t(`service.${sp.code}.desc`) }), priceLine(sp, quotes.get(sp.code) ?? null), cta));
  }
  const addons = prices.filter((p) => p.kind === 'addon');
  addonsSection.hidden = addons.length === 0;
  for (const a of addons) {
    addonsBox.append(h('li', { class: 'card' }, h('strong', { text: serviceName(a.code) }), ' ', a.is_test_value ? t('svc.price.soon') : t('svc.price.from', { price: money(a.price_cents) })));
  }
  emptyBox.hidden = services.length > 0;
}

async function load(): Promise<void> {
  alertBox.hidden = true;
  const stop = skeletonAfter(list);
  const res = await getPrices();
  if (!res.ok) { stop(); clear(list); alertBox.hidden = false; return; }
  prices = res.data;
  const real = prices.filter((p) => p.kind === 'service' && !p.is_test_value);
  const q = await Promise.all(real.map(async (p) => [p.code, await quoteFrom(p.code)] as const));
  quotes = new Map(q.filter((x): x is [string, number] => x[1] !== null));
  stop();
  render();
  status.textContent = '';
}

// The host callout stays for signed-out visitors and hosts; a signed-in customer or pro does not need it.
async function trimCallout(): Promise<void> {
  try {
    const { getSessionUser } = await import('../auth/flows');
    if (!(await getSessionUser())) return;
    const { getProfile } = await import('../auth/profile');
    const role = (await getProfile())?.role;
    if (role === 'user' || role === 'pro') $('#host-callout').hidden = true;
  } catch { /* keep it */ }
}

$('#retry').addEventListener('click', () => void load());
watchOnline($('#offline-banner'), 'svc.offline', () => void load());
onLang(render);
void load();
void trimCallout();
