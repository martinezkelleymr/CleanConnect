// Profile tab: what customers see. Public name, bio, languages, years, services, ZIPs.
import { t } from '../i18n';
import { clear, h, serviceName } from '../pages/_mk';
import { getPrices } from '../booking/api';
import { LANGUAGES, listServiceAreas } from '../booking/market';
import { cleanName } from '../booking/text';
import { getOwnPro, saveOwnPro, type OwnPro } from './api';
import { createZipPicker } from '../pages/_zips';
import type { ProCtx } from './ctx';

export async function mountProfile(panel: HTMLElement, ctx: ProCtx): Promise<void> {
  clear(panel);
  panel.append(h('p', { role: 'status', text: t('pro.loading') }));
  const [own, areas, prices] = await Promise.all([getOwnPro(ctx.uid), listServiceAreas(), getPrices()]);
  clear(panel);
  if (!own.ok || !areas.ok) {
    const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: t('auth.common.tryAgain') });
    retry.addEventListener('click', () => void mountProfile(panel, ctx));
    panel.append(h('p', { class: 'alert alert--error', role: 'alert', text: t('pro.profile.error.load') }), retry);
    return;
  }
  const p: OwnPro = own.data ?? { id: ctx.uid, public_name: '', bio: '', languages: [], years_experience: null, service_zips: [], active: false, services: [] };
  const codes = prices.ok ? prices.data.filter((x) => x.kind === 'service').map((x) => x.code) : p.services;
  let current = [...p.services];
  const err = (id: string): HTMLElement => h('p', { class: 'field__error', id: `${id}-error`, hidden: true });
  const nameIn = h('input', { class: 'input', id: 'pf-name', maxlength: '40', autocomplete: 'off', 'aria-describedby': 'pf-name-hint pf-name-error' });
  nameIn.value = p.public_name ?? '';
  const bio = h('textarea', { class: 'input', id: 'pf-bio', rows: '4', maxlength: '500', 'aria-describedby': 'pf-bio-hint' });
  bio.value = p.bio ?? '';
  const years = h('input', { class: 'input', id: 'pf-years', type: 'number', inputmode: 'numeric', min: '0', max: '60' });
  years.value = p.years_experience === null ? '' : String(p.years_experience);
  const zips = createZipPicker(areas.data, p.service_zips, () => undefined, 'pz');
  const box = (name: string, value: string, label: string, on: boolean): HTMLElement => {
    const i = h('input', { type: 'checkbox', name, value, id: `${name}-${value}` });
    i.checked = on;
    return h('label', { class: 'choice', for: `${name}-${value}` }, i, h('span', { class: 'choice__text', text: label }));
  };
  const summary = h('div', { class: 'alert alert--error', role: 'alert', tabindex: '-1', hidden: true });
  const ok = h('p', { role: 'status', 'aria-live': 'polite' });
  const save = h('button', { type: 'submit', class: 'btn btn--primary btn--block', text: t('pro.profile.save') });
  const form = h('form', { method: 'post', class: 'stack', novalidate: true },
    h('h2', { tabindex: '-1', text: t('pro.profile.title') }), h('p', { text: t('pro.profile.lead') }),
    ...(p.active ? [h('a', { href: `/pros/?id=${p.id}`, text: t('pro.profile.view') })] : [h('p', { class: 'alert alert--info', role: 'status', text: t('pro.profile.notListed') })]),
    summary,
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'pf-name', text: t('pro.field.publicName') }), nameIn, h('p', { class: 'field__hint', id: 'pf-name-hint', text: t('pro.field.publicName.hint') }), err('pf-name')),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'pf-bio', text: t('pro.field.bio') }), bio, h('p', { class: 'field__hint', id: 'pf-bio-hint', text: t('pro.field.bio.hint') })),
    h('fieldset', { class: 'stack' }, h('legend', { text: t('pro.field.languages') }), ...LANGUAGES.map((l) => box('pl', l, t(`lang.${l}`), p.languages.includes(l)))),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'pf-years', text: `${t('pro.field.years')} (${t('pro.optional')})` }), years),
    h('fieldset', { class: 'stack' }, h('legend', { text: t('pro.field.services') }), ...codes.map((c) => box('ps', c, serviceName(c), current.includes(c)))),
    h('div', { class: 'stack' }, h('p', { class: 'field__label', text: t('pro.field.zips') }), zips.el),
    save, ok);
  panel.append(form);
  const checked = (n: string): string[] => [...form.querySelectorAll<HTMLInputElement>(`input[name="${n}"]:checked`)].map((i) => i.value);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    ok.textContent = '';
    summary.hidden = true;
    nameIn.removeAttribute('aria-invalid');
    const name = cleanName(nameIn.value, 40);
    const nameErr = form.querySelector<HTMLElement>('#pf-name-error')!;
    nameErr.hidden = true;
    if (!name) { nameErr.textContent = t('pro.error.publicName'); nameErr.hidden = false; nameIn.setAttribute('aria-invalid', 'true'); nameIn.focus(); return; }
    if (ctx.offline()) { summary.textContent = t('pro.err.offline'); summary.hidden = false; summary.focus(); return; }
    const y = years.value.trim();
    save.setAttribute('aria-busy', 'true');
    const r = await saveOwnPro(ctx.uid, { public_name: name, bio: bio.value.trim() || null, languages: checked('pl'), years_experience: y === '' ? null : Number(y), service_zips: zips.get(), services: checked('ps') }, current);
    save.removeAttribute('aria-busy');
    if (!r.ok) {
      // The reserved-name refusal is invalid_input; show it next to the name field.
      if (r.word === 'invalid_input') { nameErr.textContent = t('pro.error.publicNameReserved'); nameErr.hidden = false; nameIn.setAttribute('aria-invalid', 'true'); nameIn.focus(); return; }
      summary.textContent = t(r.messageKey); summary.hidden = false; summary.focus(); return;
    }
    current = checked('ps');
    ok.textContent = t('pro.profile.saved');
    void ctx.refreshStatus();
  });
}
