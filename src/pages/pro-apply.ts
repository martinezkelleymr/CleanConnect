import '../main';
import { t } from '../i18n';
import { $, setBusy } from './_ui';
import { announce, clear, confirmDialog, h, onLang, serviceName, watchOnline } from './_mk';
import { getSessionUser } from '../auth/flows';
import { saveNext } from '../auth/next';
import { getProfile } from '../auth/profile';
import { getPrices } from '../booking/api';
import { listServiceAreas, LANGUAGES, type ServiceArea } from '../booking/market';
import { longDate } from '../booking/time';
import { latestApplication, myProStatus, submitApplication, withdrawApplication, type ApplicationFull } from '../pro/api';
import { deriveApplyState, normalizeUsPhone, phoneDigits, type ApplyState } from '../pro/state';
import { createZipPicker, type ZipPicker } from './_zips';

const view = $('#view');
const status = $('#status');
const DRAFT = 'cc.applyDraft';
let areas: ServiceArea[] = [];
let serviceCodes: string[] = [];
let isOffline: () => boolean = () => false;
let latest: ApplicationFull | null = null;
let state: ApplyState = { kind: 'signedout' };

interface Draft { legalName: string; phone: string; services: string[]; zips: string[]; languages: string[]; years: string; bio: string; supplies: string }
const loadDraft = (): Partial<Draft> => { try { return JSON.parse(sessionStorage.getItem(DRAFT) ?? '{}') as Partial<Draft>; } catch { return {}; } };
const saveDraft = (d: Draft): void => { try { sessionStorage.setItem(DRAFT, JSON.stringify(d)); } catch { /* ignore */ } };
const dropDraft = (): void => { try { sessionStorage.removeItem(DRAFT); } catch { /* ignore */ } };

function heading2(key: string): HTMLHeadingElement { return h('h2', { tabindex: '-1', id: 'state-title', text: t(key) }); }

function show(...nodes: Node[]): void { clear(view); view.append(...nodes); }

function showState(): void {
  const s = state;
  switch (s.kind) {
    case 'signedout':
      return show(heading2('apply.signedOut.title'), h('p', { text: t('apply.signedOut.body') }),
        h('a', { class: 'btn btn--primary btn--block', href: '/auth/login/', text: t('auth.login.submit') }),
        h('a', { class: 'btn btn--secondary btn--block', href: '/auth/signup/', text: t('home.cta.signup') }));
    case 'blocked': return show(heading2('apply.blocked.title'), h('p', { text: t('apply.blocked.body') }));
    case 'pending': {
      const w = h('button', { type: 'button', class: 'btn btn--ghost', text: t('apply.withdraw') });
      w.addEventListener('click', async () => {
        if (!(await confirmDialog({ titleKey: 'apply.withdraw.title', bodyKeys: ['apply.withdraw.body'], keepKey: 'apply.withdraw.keep', confirmKey: 'apply.withdraw.confirm', opener: w }))) return;
        const r = await withdrawApplication(s.id);
        if (!r.ok) { announce(status, r.messageKey); return; }
        await refresh();
        announce(status, 'apply.withdraw.done');
      });
      return show(h('span', { class: 'badge badge--requested', text: t('apply.status.submitted.badge') }), heading2('apply.status.submitted.title'), h('p', { text: t('apply.status.submitted.body') }), w);
    }
    case 'approved':
      return show(heading2('apply.status.approved.title'), h('p', { text: t('apply.status.approved.body') }), h('a', { class: 'btn btn--primary btn--block', href: '/pro/', text: t('apply.status.approved.action') }));
    case 'rejected':
      return show(heading2('apply.status.rejected.title'), h('p', { text: t('apply.status.rejected.body', { date: longDate(s.until) }) }));
    case 'reapply': return showForm(true);
    case 'form': return showForm(false);
  }
}

// ---------- the form ----------
interface Field { id: string; label: string; hint?: string }

function showForm(reapply: boolean): void {
  const old = reapply ? latest : null;
  const d = { ...loadDraft() };
  const err = (id: string): HTMLElement => h('p', { class: 'field__error', id: `${id}-error`, hidden: true });
  const summary = h('div', { class: 'alert alert--error', role: 'alert', tabindex: '-1', id: 'summary', hidden: true });
  const form = h('form', { class: 'stack', method: 'post', novalidate: true, id: 'apply-form' });
  const text = (f: Field, props: Record<string, string>, value: string): HTMLElement => {
    const input = h('input', { class: 'input', id: f.id, name: f.id, ...props, 'aria-describedby': `${f.id}-hint ${f.id}-error` });
    input.value = value;
    return h('div', { class: 'field' }, h('label', { class: 'field__label', for: f.id, text: f.label }), input, h('p', { class: 'field__hint', id: `${f.id}-hint`, text: f.hint ?? '' }), err(f.id));
  };
  const group = (id: string, legendKey: string, boxes: HTMLElement[], hint?: string): HTMLElement => h('fieldset', { class: 'stack', id }, h('legend', { text: t(legendKey) }), hint ? h('p', { class: 'field__hint', text: hint }) : null, ...boxes, err(id));
  const check = (name: string, value: string, label: string, on: boolean): HTMLElement => {
    const i = h('input', { type: 'checkbox', name, value, id: `${name}-${value}` });
    i.checked = on;
    return h('label', { class: 'choice', for: `${name}-${value}` }, i, h('span', { class: 'choice__text', text: label }));
  };

  const zips: ZipPicker = createZipPicker(areas, d.zips ?? old?.service_zips ?? [], () => { clearErr('zips'); persist(); }, 'az');
  const years0 = d.years ?? (old?.years_experience != null ? String(old.years_experience) : '');
  const bio0 = d.bio ?? old?.bio ?? '';
  const bioCount = h('p', { class: 'field__hint', id: 'bio-count', 'aria-live': 'off' });
  const bioMsg = h('p', { class: 'field__hint', role: 'status', 'aria-live': 'polite', id: 'bio-msg' });

  form.append(
    h('p', { text: t('apply.lead') }),
    ...(reapply ? [h('div', { class: 'alert alert--info', role: 'status' }, h('h2', { tabindex: '-1', id: 'state-title', text: t('apply.status.reapply.title') }), h('p', { text: t('apply.status.reapply.body') }))] : []),
    summary,
    h('fieldset', { class: 'card stack' }, h('legend', { text: t('apply.section.you') }),
      text({ id: 'legalName', label: t('apply.field.legalName'), hint: t('apply.field.legalName.hint') }, { type: 'text', autocomplete: 'name', maxlength: '120' }, d.legalName ?? old?.legal_name ?? ''),
      text({ id: 'phone', label: t('apply.field.phone'), hint: t('apply.field.phone.hint') }, { type: 'tel', inputmode: 'tel', autocomplete: 'tel-national' }, d.phone ?? (old?.phone ? phoneDigits(old.phone) : ''))),
    h('fieldset', { class: 'card stack' }, h('legend', { text: t('apply.section.work') }),
      group('services', 'pro.field.services', serviceCodes.map((c) => check('services', c, serviceName(c), (d.services ?? old?.services ?? []).includes(c)))),
      h('div', { class: 'stack', id: 'zips' }, h('p', { class: 'field__label', id: 'zips-label', text: t('pro.field.zips') }), h('p', { class: 'field__hint', text: t('pro.field.zips.hint') }), zips.el, err('zips')),
      group('languages', 'pro.field.languages', LANGUAGES.map((l) => check('languages', l, t(`lang.${l}`), (d.languages ?? old?.languages ?? []).includes(l)))),
      text({ id: 'years', label: `${t('pro.field.years')} (${t('pro.optional')})` }, { type: 'number', inputmode: 'numeric', min: '0', max: '60' }, years0),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'bio', text: `${t('pro.field.bio')} (${t('pro.optional')})` }),
        (() => { const ta = h('textarea', { class: 'input', id: 'bio', name: 'bio', rows: '4', maxlength: '500', 'aria-describedby': 'bio-hint bio-count bio-error' }); ta.value = bio0; return ta; })(),
        h('p', { class: 'field__hint', id: 'bio-hint', text: t('pro.field.bio.hint') }), bioCount, bioMsg, err('bio')),
      group('supplies', 'apply.field.supplies', [
        (() => { const l = h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'supplies', value: 'yes' }), h('span', { class: 'choice__text', text: t('apply.yes') })); return l; })(),
        (() => { const l = h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'supplies', value: 'no' }), h('span', { class: 'choice__text', text: t('apply.no') })); return l; })(),
      ])),
    h('fieldset', { class: 'card stack' }, h('legend', { text: t('apply.section.confirm') }),
      h('div', { class: 'field' }, h('label', { class: 'choice', for: 'consent-check' }, h('input', { type: 'checkbox', id: 'consent-check', name: 'consent-check', 'aria-describedby': 'consent-check-hint consent-check-error' }), h('span', { class: 'choice__text', text: t('apply.consent.check') })), h('p', { class: 'field__hint', id: 'consent-check-hint', text: t('apply.consent.check.hint') }), err('consent-check')),
      h('div', { class: 'field' }, h('label', { class: 'choice', for: 'consent-contractor' }, h('input', { type: 'checkbox', id: 'consent-contractor', name: 'consent-contractor', 'aria-describedby': 'consent-contractor-error' }), h('span', { class: 'choice__text', text: t('apply.consent.contractor') })), err('consent-contractor'))),
    h('button', { class: 'btn btn--primary btn--block', type: 'submit', id: 'submit', text: t('apply.submit') }),
  );
  show(form);
  const supp = d.supplies ?? (old ? (old.has_own_supplies ? 'yes' : 'no') : '');
  if (supp) form.querySelector<HTMLInputElement>(`input[name="supplies"][value="${supp}"]`)!.checked = true;
  const bio = form.querySelector<HTMLTextAreaElement>('#bio')!;
  const paintBio = (): void => { bioCount.textContent = t('pro.field.bio.count', { count: bio.value.length }); if (bio.value.length === 450 || bio.value.length === 500) bioMsg.textContent = bioCount.textContent; };
  paintBio();
  bio.addEventListener('input', () => { paintBio(); });

  const val = (id: string): string => form.querySelector<HTMLInputElement>(`#${id}`)?.value.trim() ?? '';
  const checked = (name: string): string[] => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
  function persist(): void {
    saveDraft({ legalName: val('legalName'), phone: val('phone'), services: checked('services'), zips: zips.get(), languages: checked('languages'), years: val('years'), bio: bio.value, supplies: checked('supplies')[0] ?? '' });
  }
  function clearErr(id: string): void {
    const e = form.querySelector<HTMLElement>(`#${id}-error`);
    if (e) { e.hidden = true; e.textContent = ''; }
    form.querySelector(`#${id}`)?.removeAttribute('aria-invalid');
    summary.querySelector(`[data-for="${id}"]`)?.closest('li')?.remove();
    if (!summary.querySelector('li')) summary.hidden = true;
  }
  form.addEventListener('input', (e) => { const id = (e.target as HTMLElement).id; if (id) clearErr(id); persist(); });
  form.addEventListener('change', (e) => { const el = e.target as HTMLInputElement; const grp = el.closest('fieldset[id]')?.id; if (grp) clearErr(grp); if (el.name === 'supplies') clearErr('supplies'); persist(); });

  function validate(): { problems: Array<[string, string]>; phone: string | null } {
    const problems: Array<[string, string]> = [];
    const phone = normalizeUsPhone(val('phone'));
    const nm = val('legalName');
    if (nm.length < 2 || nm.length > 120) problems.push(['legalName', 'apply.error.legalName']);
    if (!phone) problems.push(['phone', 'apply.error.phone']);
    if (checked('services').length < 1) problems.push(['services', 'apply.error.services']);
    if (zips.get().length < 1) problems.push(['zips', 'apply.error.zips']);
    const y = val('years');
    if (y !== '' && !(/^\d+$/.test(y) && Number(y) >= 0 && Number(y) <= 60)) problems.push(['years', 'apply.error.years']);
    if (bio.value.length > 500) problems.push(['bio', 'apply.error.bio']);
    if (checked('supplies').length < 1) problems.push(['supplies', 'apply.error.supplies']);
    if (!form.querySelector<HTMLInputElement>('#consent-check')!.checked) problems.push(['consent-check', 'apply.error.consent']);
    if (!form.querySelector<HTMLInputElement>('#consent-contractor')!.checked) problems.push(['consent-contractor', 'apply.error.consent']);
    return { problems, phone };
  }
  function showProblems(problems: Array<[string, string]>): void {
    for (const [id, key] of problems) {
      const e = form.querySelector<HTMLElement>(`#${id}-error`);
      if (e) { e.textContent = t(key); e.hidden = false; }
      form.querySelector(`#${id}`)?.setAttribute('aria-invalid', 'true');
    }
    clear(summary);
    summary.append(h('h2', { text: t(problems.length === 1 ? 'apply.error.summary.one' : 'apply.error.summary.many', { count: problems.length }) }),
      h('ul', { role: 'list' }, ...problems.map(([id, key]) => { const a = h('a', { href: `#${id}`, 'data-for': id, text: t(key) }); a.addEventListener('click', (ev) => { ev.preventDefault(); (form.querySelector<HTMLElement>(`#${id}`) ?? form.querySelector<HTMLElement>(`#${id} input`))?.focus(); }); return h('li', {}, a); })));
    summary.hidden = false;
    summary.focus();
  }
  form.querySelectorAll<HTMLInputElement>('input[type="text"],input[type="tel"],input[type="number"]').forEach((i) => i.addEventListener('blur', () => { /* validated on submit; blur clears stale errors on edit */ }));

  const btn = $<HTMLButtonElement>('#submit');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (btn.dataset.busy === 'true') return;
    const { problems, phone } = validate();
    if (problems.length || !phone) { showProblems(problems); return; }
    if (isOffline()) { showProblems([]); summary.replaceChildren(h('p', { text: t('apply.error.offline') })); summary.hidden = false; summary.focus(); return; }
    setBusy(btn, true, 'apply.submitting', 'apply.submit');
    const yr = val('years');
    const r = await submitApplication({
      legal_name: val('legalName'), phone, service_zips: zips.get(), services: checked('services'), languages: checked('languages'),
      years_experience: yr === '' ? null : Number(yr), bio: bio.value.trim() || null, has_own_supplies: checked('supplies')[0] === 'yes',
    });
    setBusy(btn, false, 'apply.submitting', 'apply.submit');
    if (!r.ok) {
      const msg = r.word === 'reapply_too_soon' && latest?.reviewed_at ? t('apply.error.reapply', { date: longDate(deriveReapply(latest.reviewed_at)) }) : t(r.messageKey);
      summary.replaceChildren(h('p', { text: msg }));
      summary.hidden = false;
      summary.focus();
      if (r.word === 'reapply_too_soon' || r.word === 'duplicate') { await refresh(); announce(status, null); }
      return;
    }
    dropDraft();
    await refresh();
    announce(status, 'apply.status.submitted.title');
  });
  if (reapply) $('#state-title').focus();
}
const deriveReapply = (iso: string): Date => new Date(new Date(iso).getTime() + 30 * 86_400_000);

async function refresh(): Promise<void> {
  const user = await getSessionUser();
  if (!user) { saveNext('/pro/apply/'); state = { kind: 'signedout' }; showState(); return; }
  const [st, app] = await Promise.all([myProStatus(), latestApplication()]);
  if (!st.ok || !app.ok) {
    show(h('p', { class: 'alert alert--error', role: 'alert', text: t('apply.error.load') }), (() => { const b = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') }); b.addEventListener('click', () => void refresh()); return b; })());
    return;
  }
  latest = app.data;
  const role = st.data.role ?? (await getProfile())?.role ?? null;
  state = deriveApplyState({ signedIn: true, role, latest: app.data }, new Date());
  showState();
  const title = document.getElementById('state-title');
  if (title && state.kind !== 'form') title.focus();
}

async function init(): Promise<void> {
  const [a, p] = await Promise.all([listServiceAreas(), getPrices()]);
  areas = a.ok ? a.data : [];
  serviceCodes = p.ok ? p.data.filter((x) => x.kind === 'service').map((x) => x.code) : [];
  await refresh();
}

isOffline = watchOnline($('#offline-banner'), 'auth.error.offline', () => { announce(status, 'auth.common.backOnline'); });
onLang(() => { if (state.kind !== 'form' && state.kind !== 'reapply') showState(); });
void init().catch(() => { show(h('p', { class: 'alert alert--error', role: 'alert', text: t('apply.error.load') })); });
