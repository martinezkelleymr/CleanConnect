import '../main';
import { t } from '../i18n';
import { $ } from './_ui';
import { announce, clear, countyNames, h, onLang, proFactLines, ratingEl, serviceName, skeletonAfter, watchOnline } from './_mk';
import { isUuid } from '../booking/text';
import { COUNTIES, LANGUAGES, getPublicPro, listPublicPros, listServiceAreas, type County, type ProFilters, type PublicPro, type ServiceArea } from '../booking/market';
import { getPrices } from '../booking/api';
import { listJoin } from '../booking/time';

const listView = $('#list-view');
const profileView = $('#profile-view');
const results = $<HTMLUListElement>('#results');
const status = $('#status');
const alertBox = $('#alert');
const alertText = $('#alert-text');
const emptyBox = $('#empty');
const moreBtn = $<HTMLButtonElement>('#more');
const clearBtn = $<HTMLButtonElement>('#clear');
const fCounty = $<HTMLSelectElement>('#f-county');
const fService = $<HTMLSelectElement>('#f-service');
const fLang = $<HTMLSelectElement>('#f-language');
const banner = $('#offline-banner');

let areas: ServiceArea[] = [];
let serviceCodes: string[] = [];
let shown: PublicPro[] = [];
let more = false;
let loadSeq = 0;
let rendered = false;

const filters = (): ProFilters => ({ county: (fCounty.value || null) as County | null, service: fService.value || null, language: fLang.value || null });
const hasFilters = (): boolean => Boolean(fCounty.value || fService.value || fLang.value);

const opt = (value: string, text: string): HTMLOptionElement => h('option', { value, text });

function fillFilters(): void {
  const keep = [fCounty.value, fService.value, fLang.value];
  fCounty.replaceChildren(opt('', t('pros.filter.any')), ...COUNTIES.map((c) => opt(c, t(`county.${c}`))));
  fService.replaceChildren(opt('', t('pros.filter.any')), ...serviceCodes.map((c) => opt(c, serviceName(c))));
  fLang.replaceChildren(opt('', t('pros.filter.any')), ...LANGUAGES.map((l) => opt(l, t(`lang.${l}`))));
  fCounty.value = keep[0] ?? ''; fService.value = keep[1] ?? ''; fLang.value = keep[2] ?? '';
}

// Query string state: unknown values are ignored, never echoed.
function readUrl(): void {
  const q = new URLSearchParams(location.search);
  const c = q.get('county'); const s = q.get('service'); const l = q.get('language');
  fCounty.value = (COUNTIES as readonly string[]).includes(c ?? '') ? c! : '';
  fService.value = serviceCodes.includes(s ?? '') ? s! : '';
  fLang.value = (LANGUAGES as readonly string[]).includes(l ?? '') ? l! : '';
}
function writeUrl(push: boolean): void {
  const q = new URLSearchParams();
  if (fCounty.value) q.set('county', fCounty.value);
  if (fService.value) q.set('service', fService.value);
  if (fLang.value) q.set('language', fLang.value);
  const url = `/pros/${q.toString() ? `?${q}` : ''}`;
  if (url !== location.pathname + location.search) (push ? history.pushState : history.replaceState).call(history, null, '', url);
}

function card(p: PublicPro): HTMLLIElement {
  const name = h('a', { href: `/pros/?id=${p.id}`, text: p.public_name });
  const facts = proFactLines(p).map((l) => h('p', { class: 'pro-card__areas', text: l }));
  const svc = p.services.map(serviceName);
  if (svc.length) {
    const extra = svc.length - 3;
    const names = svc.slice(0, 3);
    facts.push(h('p', { class: 'pro-card__areas', text: t('pros.card.services', { services: extra > 0 ? `${listJoin(names)} +${extra}` : listJoin(names) }) }));
  }
  return h('li', { class: 'pro-card' },
    h('div', { class: 'pro-card__head' }, h('h2', { class: 'pro-card__name' }, name)),
    h('div', { class: 'cluster' }, ratingEl(p.rating, p.reviews_count), h('span', { class: 'badge badge--success', text: t('pros.verified') })),
    ...facts);
}

function renderList(): void {
  clear(results);
  results.append(...shown.map(card));
  moreBtn.hidden = !more;
  clearBtn.hidden = !hasFilters();
}

function showEmpty(): void {
  clear(emptyBox);
  const none = !hasFilters();
  emptyBox.append(
    h('h2', { class: 'empty-state__title', text: t(none ? 'pros.none.title' : 'pros.empty.title') }),
    h('p', { text: t(none ? 'pros.none.body' : 'pros.empty.body') }),
  );
  if (!none) {
    const b = h('button', { type: 'button', class: 'btn btn--secondary', text: t('pros.filter.clear') });
    b.addEventListener('click', clearFilters);
    emptyBox.append(b);
  }
  emptyBox.append(h('a', { class: 'btn btn--primary', href: '/book/', text: t('pros.cta') }));
  emptyBox.hidden = false;
}

function showError(key: string): void {
  alertText.dataset.i18n = key;
  alertText.textContent = t(key);
  alertBox.hidden = false;
}

async function countyZips(c: County | null | undefined): Promise<string[]> {
  return c ? areas.filter((a) => a.county === c).map((a) => a.zip) : [];
}

async function load(append: boolean): Promise<void> {
  const seq = ++loadSeq;
  alertBox.hidden = true;
  emptyBox.hidden = true;
  const f = filters();
  const offset = append ? shown.length : 0;
  const stop = append ? () => undefined : skeletonAfter(results);
  const res = await listPublicPros(f, offset, await countyZips(f.county));
  stop();
  if (seq !== loadSeq) return;
  if (!res.ok) {
    if (!append) { shown = []; more = false; renderList(); }
    showError(res.word === 'rate_limited' ? 'pros.error.rateLimited' : 'pros.error.load');
    return;
  }
  const before = shown.length;
  shown = append ? [...shown, ...res.data.pros] : res.data.pros;
  more = res.data.more;
  renderList();
  rendered = true;
  if (append) {
    announce(status, 'pros.more.loaded', { count: res.data.pros.length });
    results.querySelectorAll<HTMLAnchorElement>('li')[before]?.querySelector('a')?.focus();
  } else if (shown.length === 0) {
    announce(status, null);
    showEmpty();
  } else {
    announce(status, shown.length === 1 && !more ? 'pros.results.one' : 'pros.results.many', { count: more ? `${shown.length}+` : shown.length });
  }
}

function clearFilters(): void {
  fCounty.value = ''; fService.value = ''; fLang.value = '';
  writeUrl(true);
  void load(false);
}

// ---------- profile ----------
let profileId: string | null = null;

async function showProfile(id: string): Promise<void> {
  profileId = id;
  listView.hidden = true;
  profileView.hidden = false;
  clear(profileView);
  profileView.append(h('p', { role: 'status', text: t('pros.loading') }));
  const [res, a] = await Promise.all([isUuid(id) ? getPublicPro(id) : Promise.resolve({ ok: true as const, data: null }), areas.length ? Promise.resolve({ ok: true as const, data: areas }) : listServiceAreas()]);
  if (profileId !== id) return;
  if (a.ok) areas = a.data;
  clear(profileView);
  const back = h('a', { class: 'back-link', href: `/pros/${sessionStorage.getItem('cc.prosQuery') ?? ''}`, text: t('pros.profile.back') });
  if (!res.ok) {
    profileView.append(back, h('h1', { text: t('pros.title') }), h('p', { class: 'alert alert--error', role: 'alert', text: t('pros.error.load') }));
    const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') });
    retry.addEventListener('click', () => void showProfile(id));
    profileView.append(retry);
    return;
  }
  const p = res.data;
  if (!p) {
    document.title = t('pros.meta.title');
    profileView.append(back, h('h1', { text: t('pros.profile.notFound.title') }), h('p', { text: t('pros.profile.notFound.body') }), h('a', { class: 'btn btn--primary', href: '/pros/', text: t('pros.profile.back') }));
    return;
  }
  document.title = t('pros.profile.meta.title', { name: p.public_name });
  const langs = p.languages.map((l) => t(`lang.${l}`));
  profileView.append(
    back,
    h('h1', { text: p.public_name }),
    h('div', { class: 'cluster' }, ratingEl(p.rating, p.reviews_count), h('span', { class: 'badge badge--success', text: t('pros.verified') })),
    ...proFactLines(p).slice(0, 2).map((l) => h('p', { text: l })),
    h('h2', { text: t('pros.profile.languages') }), h('p', { text: langs.length ? listJoin(langs) : '-' }),
    h('h2', { text: t('pros.profile.about') }),
    p.bio ? h('p', { class: 'pro-bio', text: p.bio }) : h('p', { text: t('pros.profile.noBio') }),
    h('h2', { text: t('pros.profile.services') }),
    h('ul', { role: 'list' }, ...p.services.map((s) => h('li', { text: serviceName(s) }))),
    h('h2', { text: t('pros.profile.areas') }),
    h('ul', { role: 'list' }, ...countyNames(p.service_zips, areas).map((c) => h('li', { text: c }))),
    h('a', { class: 'btn btn--primary btn--block', href: `/book/?pro=${p.id}`, text: t('pros.profile.book', { name: p.public_name }) }),
    h('p', { class: 'field__hint', text: t('pros.profile.bookHint', { name: p.public_name }) }),
  );
}

function route(): void {
  const id = new URLSearchParams(location.search).get('id');
  if (id !== null) { void showProfile(id); return; }
  profileId = null;
  profileView.hidden = true;
  listView.hidden = false;
  document.title = t('pros.meta.title');
  readUrl();
  void load(false);
}

async function init(): Promise<void> {
  watchOnline(banner, 'pros.offline', () => route());
  const [a, p] = await Promise.all([listServiceAreas(), getPrices()]);
  if (a.ok) areas = a.data;
  serviceCodes = p.ok ? p.data.filter((x) => x.kind === 'service').map((x) => x.code) : [];
  fillFilters();
  if (!a.ok && !new URLSearchParams(location.search).has('id')) { showError('pros.error.load'); }
  route();
}

const onFilter = (): void => { sessionStorage.setItem('cc.prosQuery', location.search); writeUrl(true); sessionStorage.setItem('cc.prosQuery', location.search); void load(false); };
for (const s of [fCounty, fService, fLang]) s.addEventListener('change', onFilter);
$('#filters').addEventListener('submit', (e) => e.preventDefault());
clearBtn.addEventListener('click', clearFilters);
moreBtn.addEventListener('click', () => void load(true));
$('#retry').addEventListener('click', () => void load(false));
window.addEventListener('popstate', route);
onLang(() => { fillFilters(); if (profileId) void showProfile(profileId); else if (rendered) { renderList(); if (!emptyBox.hidden) showEmpty(); } });
void init();
