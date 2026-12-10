import '../main';
import { t } from '../i18n';
import { $ } from './_ui';
import { announce, clear, h, onLang, watchOnline } from './_mk';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import { myProStatus, setAcceptingJobs } from '../pro/api';
import { pickBanner, type ProStatus } from '../pro/state';
import type { ProCtx } from '../pro/ctx';
import { clearAccess, paint as paintJobs, reload as reloadJobs } from '../pro/jobs-view';

type Tab = 'jobs' | 'hours' | 'profile';
const TABS: Tab[] = ['jobs', 'hours', 'profile'];
const gate = $('#gate');
const area = $('#area');
const statusLine = $('#status');
let status: ProStatus | null = null;
let uid = '';
let offlineNow: () => boolean = () => false;
let active: Tab = 'jobs';
const loaded = new Set<Tab>();

const ctx: ProCtx = {
  get uid() { return uid; },
  say: (key, vars) => announce(statusLine, key, vars),
  offline: () => offlineNow(),
  refreshStatus: async () => { const r = await myProStatus(); if (r.ok) { status = r.data; paintStatus(); } },
  goTab: (tab, sel) => { setTab(tab, true); if (sel) window.setTimeout(() => document.querySelector<HTMLElement>(`#panel-${tab} ${sel}`)?.focus(), 50); },
};

function gateMessage(titleKey: string, bodyKey: string | null, links: Array<[string, string, boolean]>): void {
  area.hidden = true;
  clear(gate);
  gate.append(h('h2', { tabindex: '-1', id: 'gate-title', text: t(titleKey) }), ...(bodyKey ? [h('p', { text: t(bodyKey) })] : []),
    ...links.map(([href, key, primary]) => h('a', { class: `btn ${primary ? 'btn--primary' : 'btn--secondary'} btn--block`, href, text: t(key) })));
}

// ---------- status card and banners ----------
function paintStatus(): void {
  if (!status) return;
  const s = status;
  const dl = $('#status-list');
  clear(dl);
  const row = (k: string, v: string): void => { dl.append(h('div', {}, h('dt', { text: t(k) }), h('dd', { text: v }))); };
  row('pro.status.listed', t(s.active ? 'pro.status.yes' : 'pro.status.no'));
  row('pro.status.check', t(s.background_check_status === 'passed' ? 'pro.check.passed' : 'pro.check.pending'));
  row('pro.status.hours', t(s.has_availability ? 'pro.status.set' : 'pro.status.notSet'));
  const sw = $<HTMLButtonElement>('#accepting');
  sw.setAttribute('aria-checked', String(s.accepting_jobs !== false));
  $('#accepting-state').textContent = t(s.accepting_jobs !== false ? 'pro.accepting.on' : 'pro.accepting.off');
  const b = pickBanner(s);
  const box = $('#banner');
  const action = $<HTMLButtonElement>('#banner-action');
  action.hidden = true;
  box.hidden = false;
  if (b === 'live') { $('#banner-title').textContent = ''; $('#banner-body').textContent = t('pro.status.live'); return; }
  $('#banner-title').textContent = t(`pro.banner.${b}.title`);
  $('#banner-body').textContent = t(`pro.banner.${b}.body`);
  if (b === 'hours') { action.hidden = false; action.textContent = t('avail.setHours'); action.dataset.act = 'hours'; }
  if (b === 'paused') { action.hidden = false; action.textContent = t('pro.banner.paused.action'); action.dataset.act = 'resume'; }
}

async function toggleAccepting(next: boolean): Promise<void> {
  const err = $('#accepting-error');
  err.hidden = true;
  if (offlineNow()) { err.textContent = t('pro.err.offline'); err.hidden = false; return; }
  const prev = status?.accepting_jobs;
  if (status) status.accepting_jobs = next;
  paintStatus();
  const r = await setAcceptingJobs(uid, next);
  if (!r.ok) {
    if (status) status.accepting_jobs = prev ?? true;
    paintStatus();
    err.textContent = t('pro.accepting.error');
    err.hidden = false;
  }
}

$('#accepting').addEventListener('click', () => void toggleAccepting(status?.accepting_jobs === false));
$('#banner-action').addEventListener('click', (e) => {
  const a = (e.currentTarget as HTMLElement).dataset.act;
  if (a === 'hours') ctx.goTab('hours', '[data-add]');
  if (a === 'resume') void toggleAccepting(true);
});

// ---------- tabs and hash routing ----------
function setTab(tab: Tab, push: boolean): void {
  active = tab;
  for (const x of TABS) {
    const sel = x === tab;
    const btn = $<HTMLButtonElement>(`#tab-${x}`);
    btn.setAttribute('aria-selected', String(sel));
    btn.tabIndex = sel ? 0 : -1;
    $(`#panel-${x}`).hidden = !sel;
  }
  if (push && location.hash !== `#${tab}`) history.pushState(null, '', `#${tab}`);
  void ensureLoaded(tab);
}

async function ensureLoaded(tab: Tab): Promise<void> {
  const panel = $(`#panel-${tab}`);
  if (tab === 'jobs') { if (!loaded.has('jobs') || ctx.offline()) { loaded.add('jobs'); await reloadJobs(ctx, panel, status); } else paintJobs(); return; }
  if (loaded.has(tab) && !ctx.offline()) return;
  if (ctx.offline()) { clear(panel); panel.append(h('p', { class: 'alert alert--info', text: t('pro.err.offline') })); loaded.delete(tab); return; }
  loaded.add(tab);
  if (tab === 'hours') (await import('../pro/hours-view')).mountHours(panel, ctx);
  else (await import('../pro/profile-view')).mountProfile(panel, ctx);
}

function fromHash(): void {
  const h0 = location.hash;
  if (/^#job=/.test(h0)) { if (active !== 'jobs') setTab('jobs', false); else paintJobs(); return; }
  const tab = h0.slice(1) as Tab;
  if (TABS.includes(tab)) { if (tab !== active) setTab(tab, false); else if (tab === 'jobs') paintJobs(); }
  else if (active === 'jobs') paintJobs();
}

$('#tabs').addEventListener('keydown', (e) => {
  const i = TABS.indexOf(active);
  const k = (e as KeyboardEvent).key;
  const n = k === 'ArrowRight' ? (i + 1) % 3 : k === 'ArrowLeft' ? (i + 2) % 3 : k === 'Home' ? 0 : k === 'End' ? 2 : -1;
  if (n < 0) return;
  e.preventDefault();
  setTab(TABS[n]!, true);
  $<HTMLButtonElement>(`#tab-${TABS[n]}`).focus();
});
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab as Tab, true)));
window.addEventListener('hashchange', fromHash);
window.addEventListener('popstate', fromHash);

// ---------- boot ----------
async function init(): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext('/pro/'); return gateMessage('pro.signedOut.title', null, [['/auth/login/', 'auth.login.submit', true]]); }
  uid = user.id;
  const st = await myProStatus();
  if (!st.ok) {
    gateMessage('pro.jobs.error.load', null, []);
    const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') });
    retry.addEventListener('click', () => void init());
    gate.append(retry);
    return;
  }
  status = st.data;
  if (status.role !== 'pro') return gateMessage('pro.notPro.title', 'pro.notPro.body', [['/pro/apply/', 'pro.notPro.apply', true], ['/bookings/', 'nav.bookings', false]]);
  gate.hidden = true;
  area.hidden = false;
  paintStatus();
  const first = TABS.find((x) => `#${x}` === location.hash) ?? 'jobs';
  loaded.clear();
  setTab(first, false);
}

offlineNow = watchOnline($('#offline-banner'), 'pro.err.offline', () => {
  announce(statusLine, 'auth.common.backOnline');
  loaded.clear();
  if (status) void ensureLoaded(active);
});
// Offline: the pro area never shows stale jobs or an old address.
window.addEventListener('offline', () => { clearAccess(); if (loaded.has('jobs')) { clear($('#panel-jobs')); $('#panel-jobs').append(h('p', { class: 'alert alert--info', text: t('pro.jobs.offline') })); } });
// Refresh the list when the page comes back to the front (not the access call: each read with notes is audited).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && status && active === 'jobs' && !/^#job=/.test(location.hash) && !offlineNow()) void reloadJobs(ctx, $('#panel-jobs'), status, true);
});
setInterval(() => { if (document.visibilityState === 'visible' && status && active === 'jobs' && !/^#job=/.test(location.hash) && !offlineNow()) void reloadJobs(ctx, $('#panel-jobs'), status, true); }, 60_000);
onLang(() => { if (status) { paintStatus(); } });
void init().catch(() => gateMessage('pro.jobs.error.load', null, []));
