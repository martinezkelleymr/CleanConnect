// The console page: the access gate (spec 8.1), the agent list and layout (8.2), counters (8.6) and banners
// (read-only, budget 8.4, offline). The document title stays "CleanConnect" and nothing about agents is shown until
// the session call answers 200. A 401/403 on any later call replaces the page and drops what was on screen.
import { saveNext } from '../auth/next';
import { ApiError, consoleCall, hasCsrf, login } from './api';
import { paneAgent, refreshPaneControls, renderChatPane, repaintProposal, showProposal, teardownPane } from './chat';
import { el, focusHeading, nextId } from './dom';
import { getLocale, t } from './i18n';
import {
  agentByName, budgetFromSession, dropConsoleData, hooks, isReadOnly, state, type Screen,
} from './state';
import type { AgentSummary, SessionInfo } from './types';

const WIDE = '(min-width: 60rem)';
const SETUP_GUIDE = '/guide/';
let main: HTMLElement;
let wide: MediaQueryList | null = null;
let layout: { side: HTMLElement; mainHost: HTMLElement; counters: HTMLElement; banners: HTMLElement } | null = null;

// ---------------------------------------------------------------- screens

function setTitle(consoleOpen: boolean): void {
  document.title = consoleOpen ? t('console.meta.title') : 'CleanConnect';
}

function show(screen: Screen, build: () => HTMLElement[], focus = true): void {
  state.screen = screen;
  teardownPane();
  layout = null;
  main.removeAttribute('aria-busy');
  main.replaceChildren(...build());
  setTitle(screen === 'console');
  if (focus) focusHeading(main.querySelector<HTMLElement>('h1'));
}

const h1 = (text: string) => el('h1', { tabindex: -1 }, text);

function linkButton(text: string, href: string, onClick?: () => void): HTMLAnchorElement {
  const a = el('a', { class: 'btn btn--primary', href }, text);
  if (onClick) a.addEventListener('click', onClick);
  return a;
}

function showChecking(): void {
  state.screen = 'checking';
  main.setAttribute('aria-busy', 'true');
  main.replaceChildren(el('p', { class: 'chat-status', role: 'status' }, t('console.loading')));
  setTitle(false);
}

function showDisabled(): void {
  show('disabled', () => [h1(t('console.disabled.title')), el('p', {}, t('console.disabled.body')),
    el('p', {}, t('console.disabled.hint')), el('p', {}, el('a', { class: 'btn btn--secondary', href: SETUP_GUIDE }, t('console.disabled.action')))]);
}

function showSignIn(): void {
  show('signin', () => [h1(t('auth.login.title')), el('p', {}, t('auth.console.signin')),
    el('p', {}, linkButton(t('auth.login.submit'), '/auth/login/', () => saveNext('/console/')))]);
}

function showForbidden(): void {
  show('forbidden', () => [h1(t('auth.console.denied.title')), el('p', {}, t('auth.console.denied.body')),
    el('p', {}, linkButton(t('auth.console.denied.action'), '/'))]);
}

function showError(): void {
  const retry = el('button', { class: 'btn btn--primary', type: 'button' }, t('console.retry'));
  retry.addEventListener('click', () => void boot());
  show('error', () => [h1(t('console.title')), el('p', { class: 'alert alert--error', role: 'alert' }, t('console.error.generic')), el('p', {}, retry)]);
}

// ---------------------------------------------------------------- gate

/** True while boot() is opening the console, so a session error during it is not answered by another boot(). */
let connecting = false;

/** Maps a gate answer to its screen. Returns true when it handled the error. */
function handleGate(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 503 && e.code === 'disabled') { dropConsoleData(); showDisabled(); return true; }
  if (e.code === 'console_session_required' || (e.code === 'csrf_failed' && !hasCsrf() && state.screen !== 'console')) {
    // The console session ended (idle or absolute limit, a new Supabase session, logout in another tab). There is no
    // console password: open a new console session automatically, once. In-memory state (agent list, chat, an open
    // proposal) is kept and shown again (spec 8.5); nothing that failed is retried. If the session is refused again
    // while opening, it is an error, not a loop.
    if (connecting) return false;
    state.streaming?.controller.abort();
    if (state.screen === 'console') state.sessionNotice = t('console.error.sessionEnded');
    void boot();
    return true;
  }
  if (e.status === 401) { dropConsoleData(); showSignIn(); return true; }
  if (e.status === 403 && e.code === 'forbidden') { dropConsoleData(); showForbidden(); return true; }
  return false;
}

async function openConsole(): Promise<void> {
  const [session, agents] = await Promise.all([
    consoleCall<SessionInfo>('GET', 'session'),
    consoleCall<{ agents: AgentSummary[] }>('GET', 'agents').then((r) => r.agents).catch((err: unknown) => {
      if (err instanceof ApiError && [401, 403, 503].includes(err.status)) throw err;
      return null;
    }),
  ]);
  state.session = session;
  state.budget = budgetFromSession(session);
  if (agents) { state.agents = agents; state.agentsError = false; } else if (!state.agents) state.agentsError = true;
  const fromHash = agentFromHash();
  if (fromHash) state.selected = fromHash;
  else if (state.selected && !agentByName(state.selected)) state.selected = null;
  renderConsole(true);
}

/**
 * Opens the console: the login action (no password; the server runs the guard, the fresh role check and the Origin
 * check, then sets the cookie and returns the CSRF token) unless this page view already holds a token, then the
 * session and agents calls. A 401 shows the sign-in screen, a 403 the no-access screen.
 */
export async function boot(): Promise<void> {
  connecting = true;
  showChecking();
  try {
    if (!hasCsrf()) await login();
    await openConsole();
  } catch (e) {
    state.sessionNotice = null;
    if (!handleGate(e)) showError();
  } finally {
    connecting = false;
  }
}

// ---------------------------------------------------------------- console layout (row 6)

function agentFromHash(): string | null {
  const m = /^#agent=([a-z0-9-]{1,64})$/.exec(location.hash);
  return m && agentByName(m[1]!) ? m[1]! : null;
}

function counters(): HTMLElement {
  const s = state.session!;
  const box = el('div', { class: 'counters', role: 'status' });
  const list = el('div', { class: 'counters__list' },
    el('p', {}, t('console.counter.approvals', { left: s.approvals_left_today, total: s.approvals_per_day })),
    el('p', {}, t('console.counter.deploys', { used: s.deploys_this_month, limit: s.deploy_limit })));
  box.append(list);
  if (s.approvals_left_today <= 0) box.append(el('p', { class: 'budget__state' }, t('console.counter.approvals.none')));
  if (s.deploys_this_month >= s.deploy_limit) box.append(el('p', { class: 'budget__state' }, t('console.counter.deploys.blocked')));
  else if (s.deploys_this_month >= s.deploy_warn_at) box.append(el('p', { class: 'budget__state' }, t('console.counter.deploys.warn')));
  return box;
}

function banners(): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (state.offline) out.push(el('p', { class: 'alert alert--error', role: 'status', id: 'console-offline' }, t('offline.banner')));
  if (state.sessionNotice) out.push(el('p', { class: 'alert alert--info', role: 'status', id: 'console-session-notice' }, state.sessionNotice));
  if (isReadOnly()) {
    out.push(el('div', { class: 'alert alert--info', id: 'console-readonly', role: 'status' }, el('div', {},
      el('p', {}, el('strong', {}, t('console.readonly.title'))),
      el('p', {}, t('console.readonly.body')),
      el('p', {}, el('a', { href: SETUP_GUIDE }, t('console.disabled.action'))))));
  }
  const b = state.budget;
  if (b) {
    const month = b.kind === 'month';
    let body = t('console.budget.day.body');
    if (month) {
      const until = b.until ? new Date(b.until) : firstOfNextMonth();
      const date = new Intl.DateTimeFormat(getLocale() === 'es' ? 'es-US' : 'en-US', { dateStyle: 'long', timeZone: 'America/New_York' }).format(until);
      body = t('console.budget.month.body', { date });
    }
    out.push(el('div', { class: 'budget budget--stop', role: 'status', id: 'console-budget' },
      el('div', { class: 'budget__row' }, el('span', { class: 'budget__label' }, t(month ? 'console.budget.month.title' : 'console.budget.day.title'))),
      el('p', { class: 'budget__state' }, body)));
  }
  return out;
}

function firstOfNextMonth(): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 12));
}

function agentCards(list: AgentSummary[]): HTMLElement {
  const ul = el('ul', { class: 'agent-cards', role: 'list' });
  for (const a of list) {
    const id = nextId('agent');
    const open = el('button', { class: 'btn btn--primary', type: 'button', 'data-agent': a.name }, t('console.agent.open', { name: a.name }));
    open.addEventListener('click', () => select(a.name));
    ul.append(el('li', {}, el('article', { class: 'agent-card', 'aria-labelledby': id },
      el('h3', { class: 'agent-card__name', id }, a.name),
      el('p', {}, a.description),
      el('dl', { class: 'agent-card__meta' },
        el('div', {}, el('dt', {}, t('console.agent.model')), el('dd', {}, a.model)),
        el('div', {}, el('dt', {}, t('console.agent.personality')), el('dd', {}, a.personality)),
        el('div', {}, el('dt', {}, t('console.agent.knowledge')), el('dd', {}, String(a.knowledge_files)))),
      open)));
  }
  return ul;
}

function agentRows(list: AgentSummary[]): HTMLElement {
  const ul = el('ul', { class: 'agent-list', role: 'list' });
  for (const a of list) {
    const row = el('button', { type: 'button', class: 'agent-row', 'data-agent-row': a.name, 'aria-current': state.selected === a.name ? 'true' : false },
      el('span', { class: 'agent-row__name' }, a.name),
      el('span', { class: 'agent-row__meta' }, el('span', { class: 'chip' }, a.model)),
      el('span', { class: 'agent-row__line' }, a.personality),
      el('span', { class: 'agent-row__count' }, `${a.knowledge_files} ${t('console.agent.knowledge').toLowerCase()}`));
    row.addEventListener('click', () => select(a.name));
    ul.append(el('li', {}, row));
  }
  return ul;
}

function renderSide(): HTMLElement {
  const headingId = nextId('agents-title');
  const side = el('nav', { class: 'console__side', 'aria-labelledby': headingId }, el('h2', { id: headingId, tabindex: -1 }, t('console.agents.title')));
  if (state.agentsError) {
    const retry = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.retry'));
    retry.addEventListener('click', () => void openConsole().catch((e) => { if (!handleGate(e)) showError(); }));
    side.append(el('p', { class: 'alert alert--error', role: 'alert' }, t('console.agents.error')), el('p', {}, retry));
  } else if (!state.agents || state.agents.length === 0) {
    side.append(el('p', {}, t('console.agents.empty')));
  } else {
    side.append(agentCards(state.agents), agentRows(state.agents));
  }
  return side;
}

/** Phones: the cards OR the chat; desktop: sidebar AND pane. Resizing keeps the selection and the typed text. */
function applyWidth(): void {
  if (!layout) return;
  const isWide = wide?.matches ?? true;
  const selected = Boolean(state.selected && agentByName(state.selected));
  layout.side.hidden = !isWide && selected;
  layout.mainHost.hidden = !isWide && !selected;
  layout.mainHost.querySelectorAll<HTMLElement>('[data-back]').forEach((b) => { b.hidden = isWide; });
}

function renderPane(focus: boolean): void {
  if (!layout) return;
  const agent = state.selected && agentByName(state.selected) ? state.selected : null;
  let pane: HTMLElement;
  let heading: HTMLElement | null = null;
  if (agent) {
    const built = renderChatPane(agent, () => select(null));
    pane = built.root;
    heading = built.heading;
  } else {
    teardownPane();
    pane = el('section', { class: 'console__main' }, el('p', {}, t('console.agents.lead')));
  }
  layout.mainHost.replaceChildren(pane);
  layout.side.querySelectorAll<HTMLElement>('[data-agent-row]').forEach((r) => {
    if (r.dataset.agentRow === agent) r.setAttribute('aria-current', 'true');
    else r.removeAttribute('aria-current');
  });
  applyWidth();
  refreshControls();
  if (focus && heading) focusHeading(heading);
}

function renderConsole(focus: boolean): void {
  const counterHost = el('div', {}, counters());
  const bannerHost = el('div', { class: 'stack' }, ...banners());
  const side = renderSide();
  const mainHost = el('div', { class: 'console__main' });
  show('console', () => [h1(t('console.title')), bannerHost, counterHost, el('div', { class: 'console' }, side, mainHost)], focus);
  layout = { side, mainHost, counters: counterHost, banners: bannerHost };
  renderPane(false);
}

function select(name: string | null): void {
  if (state.sessionNotice) { state.sessionNotice = null; layout?.banners.replaceChildren(...banners()); }
  if (name === state.selected) { renderPane(true); return; }
  const prev = paneAgent();
  state.selected = name;
  history.pushState(null, '', name ? `#agent=${name}` : location.pathname + location.search);
  renderPane(true);
  if (!name && layout) {
    focusHeading(layout.side.querySelector<HTMLElement>('h2'));
    if (prev) layout.side.querySelector<HTMLElement>(`[data-agent="${CSS.escape(prev)}"]`)?.focus();
  }
}

function refreshControls(): void {
  if (!layout || state.screen !== 'console') return;
  layout.counters.replaceChildren(counters());
  layout.banners.replaceChildren(...banners());
  refreshPaneControls();
}

// ---------------------------------------------------------------- start

export function start(host: HTMLElement): void {
  main = host;
  wide = typeof matchMedia === 'function' ? matchMedia(WIDE) : null;
  wide?.addEventListener('change', applyWidth);
  hooks.handleGate = handleGate;
  hooks.refreshControls = refreshControls;
  hooks.openProposal = showProposal;
  hooks.repaintPane = () => {
    const target = repaintProposal();
    refreshControls();
    if (target) focusHeading(target);
  };
  const fromUrl = () => {
    if (state.screen !== 'console') return;
    const next = agentFromHash();
    if (next === state.selected) return;
    state.selected = next;
    renderPane(true);
  };
  window.addEventListener('popstate', fromUrl);
  window.addEventListener('hashchange', fromUrl);
  const net = () => {
    state.offline = navigator.onLine === false;
    refreshControls();
  };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  void boot();
}

/** Language change: rebuild the current screen with the new strings, keeping state. */
export function relabel(): void {
  switch (state.screen) {
    case 'checking': showChecking(); break;
    case 'disabled': showDisabled(); break;
    case 'signin': showSignIn(); break;
    case 'forbidden': showForbidden(); break;
    case 'error': showError(); break;
    case 'console': renderConsole(false); break;
  }
}
