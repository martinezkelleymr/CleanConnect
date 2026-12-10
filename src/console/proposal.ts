// The proposal panel (spec 8.5): summary, warning block, counters, the diff, and the Reject / Approve bar with its
// confirm dialogs. Approve calls POST /api/console/approve/:id with the content hash the lead looked at; the server
// re-checks paths, size, UTF-8 and the stale base, and commits straight to main.
import { t } from '../i18n/index';
import { ApiError, consoleCall } from './api';
import { confirmDialog } from './dialog';
import { renderDiff, type DiffViewer } from './diff';
import { el, isDisabled, nextId, safeGitHubUrl, setDisabled, tx } from './dom';
import { causesDeploy, errorText, githubConfigured, hooks, isReadOnlyError, state, type ProposalState } from './state';
import type { ApproveResult, ProposalView } from './types';

let viewer: DiffViewer | null = null;
let barObserver: ResizeObserver | null = null;

export function teardownProposal(): void {
  viewer?.destroy();
  viewer = null;
  barObserver?.disconnect();
  barObserver = null;
  document.documentElement.style.removeProperty('--approve-bar-h');
}

export function outcomeFromView(v: ProposalView): ProposalState['outcome'] {
  if (v.status === 'committed') return { kind: 'approved', commitUrl: v.commit_url, tokenExpiresSoon: false };
  if (v.status === 'rejected') return { kind: 'rejected' };
  if (v.status === 'stale') return { kind: 'stale' };
  return { kind: 'open' };
}

/** Why Approve is off right now, or null. The reason is shown next to the bar and linked with aria-describedby. */
function approveBlockedReason(p: ProposalState): string | null {
  const s = state.session;
  if (state.offline) return t('offline.banner');
  if (!githubConfigured()) return t('console.readonly.body');
  if (s && s.approvals_left_today <= 0) return t('console.counter.approvals.none');
  if (s && s.deploys_this_month >= s.deploy_limit && causesDeploy(p.view.files.map((f) => f.path))) return t('console.counter.deploys.blocked');
  return null;
}

function summaryBlock(text: string): HTMLElement {
  const box = el('div', { class: 'stack' });
  for (const para of text.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).slice(0, 20)) box.append(el('p', {}, para));
  return box;
}

function flagsBlock(view: ProposalView): HTMLElement | null {
  const flagged = view.files.filter((f) => f.diff.flags.length > 0);
  if (flagged.length === 0) return null;
  const list = el('ul', {});
  for (const f of flagged) {
    const item = el('li', {}, el('code', {}, f.path), ' ');
    for (const flag of f.diff.flags) item.append(el('span', { class: 'chip' }, flag), ' ');
    list.append(item);
  }
  return el('div', { class: 'alert alert--info' },
    el('div', {},
      el('p', {}, el('strong', {}, tx('console.proposal.flags.title', 'Check these files closely'))),
      el('p', {}, tx('console.proposal.flags.body', 'Some added lines touch storage, network calls, keys, outside links or scripts.')),
      list));
}

function successPanel(p: ProposalState & { outcome: { kind: 'approved' } }): { box: HTMLElement; heading: HTMLElement } {
  const heading = el('h3', { tabindex: -1 }, t('console.approve.success.title'));
  const box = el('div', { class: 'alert alert--success', role: 'status' }, el('div', { class: 'stack' }, heading,
    el('p', {}, t('console.approve.success.body'))));
  const url = safeGitHubUrl(p.outcome.commitUrl);
  if (url) {
    box.firstElementChild!.append(el('p', {}, el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' },
      t('console.approve.success.link'), el('span', { class: 'visually-hidden' }, tx('console.newTab', ' (opens in a new tab)')))));
  }
  if (p.outcome.tokenExpiresSoon) {
    box.firstElementChild!.append(el('p', {}, tx('console.github.tokenExpiring', 'The GitHub token expires soon. Rotate it in Netlify.')));
  }
  return { box, heading };
}

function stalePanel(p: ProposalState): { box: HTMLElement; heading: HTMLElement } {
  const heading = el('h3', { tabindex: -1 }, t('console.error.stale.title'));
  const redo = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.error.stale.action'));
  redo.addEventListener('click', () => {
    state.drafts.set(p.agent, tx('console.error.stale.message', 'Redo this on the latest code.'));
    hooks.repaintPane();
    document.querySelector<HTMLTextAreaElement>('[data-composer]')?.focus();
  });
  return { box: el('div', { class: 'alert alert--error', role: 'alert' }, el('div', { class: 'stack' }, heading, el('p', {}, t('console.error.stale.body')), el('p', {}, redo))), heading };
}

/** The panel for state.proposal. `focus` moves focus to the outcome heading (after a decision) or the panel title. */
export function renderProposal(p: ProposalState): { root: HTMLElement; focusTarget: HTMLElement } {
  teardownProposal();
  const titleId = nextId('proposal-title');
  const title = el('h2', { id: titleId, tabindex: -1 }, t('console.proposal.title'));
  const root = el('section', { class: 'stack', 'aria-labelledby': titleId, 'data-proposal': p.view.id }, title, summaryBlock(p.view.summary));
  let focusTarget: HTMLElement = title;

  const o = p.outcome;
  if (o.kind === 'open') {
    const s = state.session;
    const flags = flagsBlock(p.view);
    root.append(el('div', { class: 'alert alert--info' }, el('div', {},
      el('p', {}, el('strong', {}, t('console.proposal.warning.title'))),
      el('p', {}, t('console.proposal.warning.body', { left: s?.approvals_left_today ?? 0 })))));
    if (flags) root.append(flags);
  }
  root.append(el('p', {}, t('console.proposal.files', { count: p.view.files.length })));
  viewer = renderDiff(p.view.files);
  root.append(viewer.root);

  if (o.kind === 'approved') {
    const { box, heading } = successPanel({ ...p, outcome: o });
    root.append(box);
    focusTarget = heading;
  } else if (o.kind === 'rejected') {
    const done = el('p', { role: 'status', tabindex: -1 }, t('console.reject.done'));
    root.append(done);
  } else if (o.kind === 'stale') {
    const { box, heading } = stalePanel(p);
    root.append(box);
    focusTarget = heading;
  } else {
    root.append(...decisionBar(p));
  }
  return { root, focusTarget };
}

function decisionBar(p: ProposalState): HTMLElement[] {
  const s = state.session;
  const counters = el('div', { class: 'counters' }, el('div', { class: 'counters__list' },
    el('p', {}, t('console.counter.approvals', { left: s?.approvals_left_today ?? 0, total: s?.approvals_per_day ?? 5 })),
    el('p', {}, t('console.counter.deploys', { used: s?.deploys_this_month ?? 0, limit: s?.deploy_limit ?? 18 }))));
  const reasonId = nextId('approve-reason');
  const reasonText = approveBlockedReason(p);
  const reason = el('p', { id: reasonId, class: 'field__hint', hidden: !reasonText }, reasonText ?? '');
  const error = el('p', { class: 'msg__error', role: 'alert', tabindex: -1, hidden: !p.error }, p.error ?? '');

  const reject = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.reject.action'));
  const approve = el('button', { class: 'btn btn--primary', type: 'button', 'data-approve': true }, t('console.approve.action'));
  setDisabled(approve, reasonText ? reasonId : null);
  if (state.offline) setDisabled(reject, reasonId);

  const bar = el('div', { class: 'approve-bar', role: 'group', 'aria-label': tx('console.approve.bar.label', 'Review decision') },
    el('p', { class: 'approve-bar__note' }, el('strong', {}, t('console.proposal.warning.title'))),
    el('div', { class: 'approve-bar__actions' }, reject, approve));

  const showError = (msg: string): HTMLElement => {
    p.error = msg;
    error.textContent = msg;
    error.hidden = false;
    return error;
  };

  approve.addEventListener('click', () => {
    if (isDisabled(approve)) return;
    confirmDialog(approve, {
      title: t('console.approve.confirm.title'),
      body: t('console.approve.confirm.body'),
      action: t('console.approve.confirm.action'),
      busyLabel: t('console.approve.working'),
    }, async () => {
      try {
        const out = await consoleCall<ApproveResult>('POST', 'approve', p.view.id, { content_hash: p.view.content_hash });
        if (state.session) {
          state.session.approvals_left_today = out.approvals_left_today;
          state.session.deploys_this_month = out.deploys_this_month;
        }
        p.error = null;
        p.outcome = { kind: 'approved', commitUrl: out.commit_url, tokenExpiresSoon: Boolean(out.github_token_expires_soon) };
        return afterDecision();
      } catch (e) {
        return approveFailed(p, e, showError);
      }
    });
  });

  reject.addEventListener('click', () => {
    if (isDisabled(reject)) return;
    confirmDialog(reject, {
      title: t('console.reject.confirm.title'),
      body: t('console.reject.confirm.body'),
      action: t('console.reject.confirm.action'),
    }, async () => {
      try {
        await consoleCall('POST', 'reject', p.view.id, {});
        p.error = null;
        p.outcome = { kind: 'rejected' };
        hooks.refreshControls();
        hooks.repaintPane();
        return document.querySelector<HTMLTextAreaElement>('[data-composer]');
      } catch (e) {
        if (hooks.handleGate(e)) return null;
        if (e instanceof ApiError && e.status === 409 && e.code === 'invalid_transition') return reloadProposal(p);
        return showError(errorText(e, 'approve'));
      }
    });
  });

  // --approve-bar-h for the sticky bar's scroll padding (styles/components.css).
  if (typeof ResizeObserver === 'function') {
    barObserver = new ResizeObserver(([entry]) => {
      const h = Math.ceil(entry?.borderBoxSize?.[0]?.blockSize ?? bar.getBoundingClientRect().height);
      document.documentElement.style.setProperty('--approve-bar-h', `${h}px`);
    });
    barObserver.observe(bar);
  }
  return [counters, reason, error, bar];
}

function afterDecision(): HTMLElement | null {
  hooks.refreshControls();
  hooks.repaintPane();
  return document.querySelector<HTMLElement>('[data-proposal] h3[tabindex="-1"]');
}

async function reloadProposal(p: ProposalState): Promise<HTMLElement | null> {
  try {
    const view = await consoleCall<ProposalView>('GET', 'proposal', p.view.id);
    p.view = view;
    p.outcome = outcomeFromView(view);
    p.error = null;
  } catch (e) {
    if (hooks.handleGate(e)) return null;
  }
  return afterDecision();
}

function approveFailed(p: ProposalState, e: unknown, showError: (m: string) => HTMLElement): Promise<HTMLElement | null> | HTMLElement | null {
  if (e instanceof ApiError && e.code === 'console_session_required') {
    // Spec 8.5: back to the password screen; the proposal stays in memory and is shown again after login.
    p.error = null;
    hooks.handleGate(e);
    return null;
  }
  if (hooks.handleGate(e)) return null;
  if (e instanceof ApiError && e.status === 409) {
    if (e.code === 'already_committed') {
      p.outcome = { kind: 'approved', commitUrl: typeof e.data.commit_url === 'string' ? e.data.commit_url : null, tokenExpiresSoon: false };
      return afterDecision();
    }
    if (e.code === 'stale_proposal' || e.code === 'main_moved') {
      p.outcome = { kind: 'stale' };
      return afterDecision();
    }
    if (e.code === 'invalid_transition' || e.code === 'proposal_changed') return reloadProposal(p);
  }
  if (isReadOnlyError(e)) { state.readOnly = true; hooks.refreshControls(); }
  if (e instanceof ApiError && e.code === 'approvals_exhausted' && state.session) state.session.approvals_left_today = 0;
  if (e instanceof ApiError && e.code === 'deploy_budget_blocked' && state.session) state.session.deploys_this_month = state.session.deploy_limit;
  hooks.refreshControls();
  return showError(errorText(e, 'approve'));
}

/** Loads a proposal by id into state.proposal. */
export async function loadProposal(id: string, agent: string): Promise<ProposalState> {
  const view = await consoleCall<ProposalView>('GET', 'proposal', id);
  return { agent, view, outcome: outcomeFromView(view), error: null };
}

