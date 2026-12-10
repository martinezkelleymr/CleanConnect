// The proposal diff viewer (docs/specs/visual-components.md "Console", docs/specs/site-and-console-flows.md 8.5).
// Every path and line is agent-written DATA: it is set with textContent only, never parsed as HTML.
// - one <details class="diff-file"> per file, the first open; the summary holds an h3 path, a status word and the stat;
// - the table is role="presentation"; line numbers are aria-hidden; changed lines carry a short visually-hidden
//   "Added"/"Removed" prefix as real text, plus the glyph and rail from CSS;
// - under 40rem the diff wraps (.diff--wrap); from 40rem .diff__scroll is a labelled region that scrolls sideways and
//   gets tabindex="0" only when it overflows.
import { t } from '../i18n/index';
import { el, tx } from './dom';
import type { DiffLine, ProposalView } from './types';

const WRAP_QUERY = '(max-width: 39.99rem)';

const STATUS: Record<'create' | 'update' | 'delete', { key: string; badge: string }> = {
  create: { key: 'console.proposal.file.added', badge: 'badge--success' },
  update: { key: 'console.proposal.file.modified', badge: 'badge--info' },
  delete: { key: 'console.proposal.file.deleted', badge: 'badge--danger' },
};

function lineRow(line: DiffLine): HTMLTableRowElement {
  const cls = line.type === 'add' ? 'diff__line--add' : line.type === 'del' ? 'diff__line--del' : 'diff__line--ctx';
  const sign = el('td', { class: 'diff__sign' });
  if (line.type === 'add') sign.append(el('span', { class: 'visually-hidden' }, `${t('console.proposal.diff.added.short')} `));
  if (line.type === 'del') sign.append(el('span', { class: 'visually-hidden' }, `${t('console.proposal.diff.removed.short')} `));
  return el('tr', { class: cls },
    el('td', { class: 'diff__ln', 'aria-hidden': 'true' }, line.type === 'add' || line.old === undefined ? '' : String(line.old)),
    el('td', { class: 'diff__ln', 'aria-hidden': 'true' }, line.type === 'del' || line.new === undefined ? '' : String(line.new)),
    sign,
    el('td', { class: 'diff__code' }, line.text));
}

/** Gives the scroll region tabindex="0" only while it overflows (keyboard users can then scroll it). */
function syncScrollable(region: HTMLElement): void {
  const wraps = typeof matchMedia === 'function' && matchMedia(WRAP_QUERY).matches;
  if (!wraps && region.scrollWidth > region.clientWidth + 1) region.setAttribute('tabindex', '0');
  else region.removeAttribute('tabindex');
}

export interface DiffViewer { root: HTMLElement; destroy(): void }

export function renderDiff(files: ProposalView['files']): DiffViewer {
  const root = el('section', { class: 'diff', 'aria-label': tx('console.proposal.diff.region', 'Changes') });
  const regions: HTMLElement[] = [];
  files.forEach((f, i) => {
    const st = STATUS[f.action] ?? STATUS.update;
    const summary = el('summary', {},
      el('h3', { class: 'diff-file__path' }, f.path),
      el('span', { class: `badge ${st.badge}` }, t(st.key)),
      el('span', { class: 'diff__stat' }, `+${f.diff.added} −${f.diff.removed}`));
    const body = el('tbody');
    for (const h of f.diff.hunks) {
      body.append(el('tr', { class: 'diff__hunk' }, el('td', { colspan: 4 }, `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`)));
      for (const line of h.lines) body.append(lineRow(line));
    }
    if (f.diff.truncated) {
      body.append(el('tr', { class: 'diff__hunk' }, el('td', { colspan: 4 }, tx('console.proposal.diff.truncated', 'This diff is too long to show in full.'))));
    }
    const region = el('div', { class: 'diff__scroll', role: 'region', 'aria-label': t('console.proposal.diff.label', { path: f.path }) },
      el('table', { class: 'diff__table', role: 'presentation' }, body));
    regions.push(region);
    const details = el('details', { class: 'diff-file', open: i === 0 }, summary, region);
    details.addEventListener('toggle', () => syncScrollable(region));
    root.append(details);
  });

  const mq = typeof matchMedia === 'function' ? matchMedia(WRAP_QUERY) : null;
  const sync = () => {
    root.classList.toggle('diff--wrap', mq?.matches ?? false);
    regions.forEach(syncScrollable);
  };
  sync();
  mq?.addEventListener('change', sync);
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => regions.forEach(syncScrollable)) : null;
  ro?.observe(root);
  requestAnimationFrame(() => regions.forEach(syncScrollable));
  return {
    root,
    destroy() { mq?.removeEventListener('change', sync); ro?.disconnect(); },
  };
}
