// ZIP picker: one <details> per county, checkboxes of ZIPs, a live count, at most 50 chosen (no "select all").
import { t } from '../i18n';
import type { ServiceArea } from '../booking/market';
import { clear, h } from './_mk';

export const MAX_ZIPS = 50;

export interface ZipPicker { el: HTMLElement; get(): string[]; set(v: string[]): void; render(): void; focusFirst(): void }

export function createZipPicker(areas: ServiceArea[], initial: string[], onChange: () => void, idPrefix: string): ZipPicker {
  const selected = new Set(initial);
  const el = h('div', { class: 'stack' });
  const count = h('p', { class: 'field__hint', role: 'status', 'aria-live': 'polite', id: `${idPrefix}-count` });
  const note = h('p', { class: 'field__hint', role: 'status', 'aria-live': 'polite', id: `${idPrefix}-max` });
  const open = new Set<string>();

  function paint(): void {
    clear(el);
    const counties = [...new Set(areas.map((a) => a.county))];
    for (const c of counties) {
      const zs = areas.filter((a) => a.county === c);
      const chosen = zs.filter((a) => selected.has(a.zip)).length;
      const d = h('details', { class: 'card stack', 'data-county': c });
      if (open.has(c)) d.setAttribute('open', '');
      d.addEventListener('toggle', () => { if (d.open) open.add(c); else open.delete(c); });
      d.append(h('summary', { text: t('pro.field.zips.county', { county: t(`county.${c}`), count: chosen }) }));
      for (const a of zs) {
        const id = `${idPrefix}-${a.zip}`;
        const input = h('input', { type: 'checkbox', id, value: a.zip, name: `${idPrefix}-zip` });
        input.checked = selected.has(a.zip);
        const atMax = selected.size >= MAX_ZIPS && !input.checked;
        if (atMax) input.setAttribute('aria-disabled', 'true');
        input.addEventListener('click', (e) => {
          if (input.getAttribute('aria-disabled') === 'true' && input.checked) { e.preventDefault(); input.checked = false; note.textContent = t('apply.zips.max'); }
        });
        input.addEventListener('change', () => {
          if (input.checked) {
            if (selected.size >= MAX_ZIPS) { input.checked = false; note.textContent = t('apply.zips.max'); return; }
            selected.add(a.zip);
          } else selected.delete(a.zip);
          note.textContent = '';
          paint();
          el.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`)?.focus();
          onChange();
        });
        d.append(h('label', { class: 'choice', for: id }, input, h('span', { class: 'choice__text', text: `${a.zip} ${a.city}` })));
      }
      el.append(d);
    }
    count.textContent = t('pro.field.zips.count', { count: selected.size });
    el.append(count, note);
  }
  paint();
  return {
    el, get: () => [...selected], set: (v) => { selected.clear(); v.forEach((z) => selected.add(z)); paint(); },
    render: paint, focusFirst: () => el.querySelector<HTMLElement>('summary')?.focus(),
  };
}
