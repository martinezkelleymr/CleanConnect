// Jobs tab and job detail. The address and notes live in module memory only and are cleared on pagehide (W4-5).
import { t } from '../i18n';
import { announce, clear, confirmDialog, h, serviceName, skeletonAfter } from '../pages/_mk';
import { money, when } from '../booking/format';
import { getJobAccess, jobAction, myJobs, type JobAccessData } from './api';
import { groupJobs, isLateRelease, jobAccess, JOB_GROUPS, startWindow, type JobRow } from './state';
import type { ProCtx } from './ctx';
import type { ProStatus } from './state';

let jobs: JobRow[] = [];
let access: JobAccessData | null = null; // memory only
let lastKnown = new Map<string, string>();
let lastChangeNote = 0;

export const clearAccess = (): void => { access = null; };

const GROUP_KEY = { pending: 'pro.jobs.group.pending', upcoming: 'pro.jobs.group.upcoming', active: 'pro.jobs.group.active', past: 'pro.jobs.group.past' } as const;

function sizeText(j: JobRow): string {
  return j.beds === 0 ? t('pro.job.size.studio', { baths: j.baths ?? 1 }) : t('pro.job.size', { beds: j.beds ?? '-', baths: j.baths ?? '-' });
}

function badge(j: JobRow): HTMLElement {
  const past = new Date(j.scheduled_at).getTime() <= Date.now();
  const key = j.status === 'requested' ? (past ? 'bookings.status.expired' : 'pro.jobs.group.pending') : `bookings.status.${j.status}`;
  return h('span', { class: `badge badge--${j.status === 'requested' ? 'requested' : j.status}`, text: t(key) });
}

function card(j: JobRow, ctx: ProCtx, status: ProStatus | null): HTMLLIElement {
  const group = jobGroup(j);
  const li = h('li', { class: 'job-card', 'data-job': j.booking_id });
  li.append(
    h('div', { class: 'job-card__head' }, h('h4', { class: 'job-card__title', tabindex: '-1', 'data-fid': `h:${j.booking_id}`, text: serviceName(j.service) }), badge(j)),
    h('p', { class: 'job-card__time', text: when(j.scheduled_at) }),
    h('dl', { class: 'job-card__meta' },
      h('div', {}, h('dt', { text: t('bookings.where') }), h('dd', { text: [j.zip, j.county && t(`county.${j.county}`)].filter(Boolean).join(' · ') })),
      h('div', {}, h('dt', { text: '' }), h('dd', { text: sizeText(j) })),
      ...(j.addons.length ? [h('div', {}, h('dt', { text: t('bookings.extras') }), h('dd', { text: j.addons.map(serviceName).join(', ') }))] : [])),
    h('p', { class: 'job-card__pay', text: t('pro.job.earnings', { amount: money(j.earnings_cents) }) }));
  const actions = h('div', { class: 'job-card__actions' });
  if (group === 'pending') {
    const accept = h('button', { type: 'button', class: 'btn btn--primary', text: t('pro.job.accept') });
    accept.addEventListener('click', () => void doAccept(j, ctx, accept));
    const decline = h('button', { type: 'button', class: 'btn btn--secondary', text: t('pro.job.decline') });
    decline.addEventListener('click', () => void doRelease(j, ctx, decline, 'decline'));
    actions.append(accept, decline);
  } else if (group === 'upcoming' || group === 'active') {
    actions.append(h('button', { type: 'button', class: 'btn btn--primary', 'data-fid': `o:${j.booking_id}`, text: t('pro.job.open'), 'data-open': j.booking_id }));
  } else {
    li.querySelector('h4')!.replaceChildren(h('a', { href: `#job=${j.booking_id}`, text: serviceName(j.service) }));
  }
  void status;
  if (actions.childElementCount) li.append(actions);
  return li;
}

const jobGroup = (j: JobRow) => JOB_GROUPS.find((g) => groupJobs([j], new Date())[g].length) ?? 'past';

async function doAccept(j: JobRow, ctx: ProCtx, btn: HTMLButtonElement): Promise<void> {
  if (ctx.offline()) { ctx.say('pro.err.offline'); return; }
  btn.setAttribute('aria-busy', 'true');
  const r = await jobAction('accept_job', j.booking_id);
  if (!r.ok) { ctx.say(r.messageKey); if (r.word === 'pro_unavailable') await ctx.refreshStatus(); await reload(ctx, panelOf(btn), null); return; }
  await reload(ctx, panelOf(btn), null);
  ctx.say('pro.toast.accepted');
  panelOf(btn).querySelector<HTMLElement>(`[data-open="${j.booking_id}"]`)?.focus();
}

async function doRelease(j: JobRow, ctx: ProCtx, opener: HTMLElement, kind: 'decline' | 'release'): Promise<void> {
  if (ctx.offline()) { ctx.say('pro.err.offline'); return; }
  const late = kind === 'release' && isLateRelease(j.scheduled_at, new Date());
  const ok = await confirmDialog(kind === 'decline'
    ? { titleKey: 'pro.decline.title', bodyKeys: ['pro.decline.body'], keepKey: 'pro.decline.keep', confirmKey: 'pro.decline.confirm', opener }
    : { titleKey: 'pro.release.title', bodyKeys: late ? ['pro.release.body', 'pro.release.late'] : ['pro.release.body'], keepKey: 'pro.release.keep', confirmKey: 'pro.release.confirm', opener });
  if (!ok) return;
  const r = await jobAction('release_job', j.booking_id);
  const panel = document.getElementById('panel-jobs')!;
  if (!r.ok) { ctx.say(r.messageKey); }
  clearAccess();
  location.hash = '#jobs';
  await reload(ctx, panel, null);
  if (r.ok) ctx.say(kind === 'decline' ? 'pro.toast.declined' : 'pro.toast.released');
}

const panelOf = (el: HTMLElement): HTMLElement => (el.closest('[role="tabpanel"]') as HTMLElement | null) ?? document.getElementById('panel-jobs')!;

let current: { ctx: ProCtx; panel: HTMLElement; status: ProStatus | null } | null = null;

/** Loads my_jobs and paints the list (or the detail if #job= is set). */
export async function reload(ctx: ProCtx, panel: HTMLElement, status: ProStatus | null, quiet = false): Promise<void> {
  current = { ctx, panel, status: status ?? current?.status ?? null };
  if (ctx.offline() && !quiet) { jobs = []; clearAccess(); clear(panel); panel.append(h('p', { class: 'alert alert--info', text: t('pro.jobs.offline') })); return; }
  const list = h('ul', { class: 'job-list' });
  const stop = quiet ? () => undefined : (() => { clear(panel); panel.append(list); return skeletonAfter(list); })();
  const res = await myJobs();
  stop();
  if (!res.ok) {
    if (quiet) return;
    clear(panel);
    const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') });
    retry.addEventListener('click', () => void reload(ctx, panel, null));
    panel.append(h('p', { class: 'alert alert--error', role: 'alert', text: t('pro.jobs.error.load') }), retry);
    return;
  }
  const prev = lastKnown;
  jobs = res.data;
  lastKnown = new Map(jobs.map((j) => [j.booking_id, j.status]));
  if (quiet && prev.size >= 0 && panel.dataset.view !== 'detail') liveNote(ctx, prev);
  paint();
}

function liveNote(ctx: ProCtx, prev: Map<string, string>): void {
  if (prev.size === 0 && lastKnown.size === 0) return;
  const added = [...lastKnown.keys()].some((k) => !prev.has(k));
  const removed = [...prev.keys()].some((k) => !lastKnown.has(k));
  const changed = [...lastKnown].some(([k, v]) => prev.has(k) && prev.get(k) !== v);
  if (added) ctx.say('pro.live.new');
  else if (removed) ctx.say('pro.live.removed');
  else if (changed && Date.now() - lastChangeNote > 10_000) { lastChangeNote = Date.now(); ctx.say('pro.live.changed'); }
}

export function paint(): void {
  if (!current) return;
  const { ctx, panel, status } = current;
  const hash = location.hash;
  const m = /^#job=([0-9a-f-]{36})$/i.exec(hash);
  if (m) { void showDetail(m[1]!, ctx, panel); return; }
  panel.dataset.view = 'list';
  clearAccess();
  clear(panel);
  panel.append(h('h2', { tabindex: '-1', id: 'jobs-title', text: t('pro.jobs.title') }));
  if (jobs.length === 0) {
    if (status && !status.has_availability) {
      const b = h('button', { type: 'button', class: 'btn btn--primary', text: t('avail.setHours') });
      b.addEventListener('click', () => ctx.goTab('hours', '[data-add]'));
      panel.append(h('div', { class: 'empty-state' }, h('h3', { class: 'empty-state__title', text: t('avail.empty') }), b));
    } else panel.append(h('div', { class: 'empty-state' }, h('h3', { class: 'empty-state__title', text: t('pro.jobs.empty.title') }), h('p', { text: t('pro.jobs.empty.body') })));
    return;
  }
  const groups = groupJobs(jobs, new Date());
  for (const g of JOB_GROUPS) {
    if (!groups[g].length) continue;
    panel.append(h('h3', { text: t(GROUP_KEY[g]) }), h('ul', { class: 'job-list' }, ...groups[g].map((j) => card(j, ctx, status))));
  }
  panel.querySelectorAll<HTMLElement>('[data-open]').forEach((b) => b.addEventListener('click', () => { location.hash = `#job=${b.dataset.open}`; }));
}

async function showDetail(id: string, ctx: ProCtx, panel: HTMLElement): Promise<void> {
  const j = jobs.find((x) => x.booking_id === id);
  panel.dataset.view = 'detail';
  clear(panel);
  const back = h('a', { class: 'back-link', href: '#jobs', text: t('pro.job.back') });
  if (!j) { panel.append(back, h('p', { text: t('pro.err.gone') })); return; }
  const title = h('h2', { tabindex: '-1', id: 'job-title', text: t('pro.job.detail.title') });
  panel.append(back, title, h('p', { class: 'job-card__time', text: `${serviceName(j.service)} · ${when(j.scheduled_at)}` }),
    h('p', { text: sizeText(j) }), ...(j.addons.length ? [h('p', { text: `${t('bookings.extras')}: ${j.addons.map(serviceName).join(', ')}` })] : []),
    h('p', { class: 'job-card__pay', text: t('pro.job.earnings', { amount: money(j.earnings_cents) }) }));
  title.focus();
  const now = new Date();
  const mode = jobAccess(j, now);
  const box = h('section', { class: 'card stack', 'aria-labelledby': 'access-title' }, h('h3', { id: 'access-title', text: t('pro.job.address') }));
  panel.append(box);
  if (mode === 'hidden') {
    box.append(h('p', { text: t('pro.job.access.hidden') }));
  } else if (mode === 'ended') {
    box.append(h('p', { text: t('pro.job.access.ended') }));
  } else {
    box.append(h('p', { class: 'field__hint', text: t('pro.job.access.privacy') }), h('p', { class: 'field__hint', text: t('pro.job.privacy') }));
    const slot = h('div', { class: 'stack' }, h('p', { role: 'status', text: t('common.loading') }));
    box.append(slot);
    const r = await getJobAccess(id);
    if (location.hash !== `#job=${id}`) { access = null; return; }
    clear(slot);
    if (!r.ok) { slot.append(h('p', { class: 'alert alert--error', role: 'alert', text: t(r.messageKey) })); }
    else {
      access = r.data; // memory only
      // textContent only: the name is already stripped of bidi and control characters.
      slot.append(h('p', {}, h('strong', { text: `${t('pro.job.address')}: ` }), document.createTextNode([access.address_line, access.zip].filter(Boolean).join(', '))));
      if (access.customer_name) slot.append(h('p', {}, h('strong', { text: `${t('pro.job.customer')}: ` }), document.createTextNode(access.customer_name)));
      slot.append(mode === 'open'
        ? h('p', {}, h('strong', { text: `${t('pro.job.notes')}: ` }), access.access_notes ? h('span', { class: 'pro-bio', text: access.access_notes }) : document.createTextNode(t('pro.job.notes.none')))
        : h('p', { class: 'field__hint', text: t('pro.job.notes.later') }));
    }
  }
  // actions
  const actions = h('div', { class: 'job-card__actions' });
  if (j.status === 'requested' && new Date(j.scheduled_at) > now) {
    const a = h('button', { type: 'button', class: 'btn btn--primary', text: t('pro.job.accept') });
    a.addEventListener('click', async () => {
      if (ctx.offline()) return ctx.say('pro.err.offline');
      const r = await jobAction('accept_job', id);
      if (!r.ok) { ctx.say(r.messageKey); if (r.word === 'pro_unavailable') await ctx.refreshStatus(); await reload(ctx, panel, null); return; }
      await reload(ctx, panel, null);
      ctx.say('pro.toast.accepted');
    });
    const d = h('button', { type: 'button', class: 'btn btn--secondary', text: t('pro.job.decline') });
    d.addEventListener('click', () => void doRelease(j, ctx, d, 'decline'));
    actions.append(a, d);
  } else if (j.status === 'accepted') {
    const w = startWindow(j.scheduled_at, now);
    const hint = h('p', { class: 'field__hint', id: 'start-hint', text: w === 'early' ? t('pro.job.startHint') : w === 'late' ? t('pro.job.startLate') : '' });
    const s = h('button', { type: 'button', class: 'btn btn--primary', text: t('pro.job.start'), 'aria-describedby': w === 'open' ? null : 'start-hint' });
    if (w !== 'open') s.setAttribute('aria-disabled', 'true');
    s.addEventListener('click', async () => {
      if (s.getAttribute('aria-disabled') === 'true') return;
      if (ctx.offline()) return ctx.say('pro.err.offline');
      const r = await jobAction('start_job', id);
      await reload(ctx, panel, null);
      ctx.say(r.ok ? 'pro.toast.started' : r.messageKey);
    });
    const rel = h('button', { type: 'button', class: 'btn btn--secondary', text: t('pro.job.release') });
    rel.addEventListener('click', () => void doRelease(j, ctx, rel, 'release'));
    actions.append(s, rel);
    panel.append(hint);
  } else if (j.status === 'in_progress') {
    const c = h('button', { type: 'button', class: 'btn btn--primary', text: t('pro.job.complete') });
    c.addEventListener('click', async () => {
      if (ctx.offline()) return ctx.say('pro.err.offline');
      if (!(await confirmDialog({ titleKey: 'pro.complete.title', bodyKeys: ['pro.complete.body'], keepKey: 'pro.complete.keep', confirmKey: 'pro.complete.confirm', opener: c }))) return;
      const r = await jobAction('complete_job', id);
      clearAccess();
      location.hash = '#jobs';
      await reload(ctx, panel, null);
      ctx.say(r.ok ? 'pro.toast.completed' : r.messageKey);
    });
    actions.append(c);
  }
  if (actions.childElementCount) panel.append(actions);
}

// Nothing about the address survives leaving the page (W4-5).
window.addEventListener('pagehide', () => {
  access = null;
  if (/^#job=/.test(location.hash)) { history.replaceState(null, '', '#jobs'); document.querySelectorAll('#panel-jobs *').forEach(() => undefined); const p = document.getElementById('panel-jobs'); if (p && p.dataset.view === 'detail') clear(p); }
});

export const jobsAnnounce = announce;
