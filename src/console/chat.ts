// The chat pane (spec 8.3): conversation log, status line, composer with Send/Stop, agent jobs (8.4 long work) and
// the proposal panel (8.5). Agent text is rendered with textContent only; the streaming message has aria-busy="true"
// and aria-live="off" so tokens are not read one by one, and the status line says when the reply is ready.
import { t } from './i18n';
import { ApiError, consoleCall, streamChat } from './api';
import { el, focusHeading, isDisabled, nextId, setDisabled } from './dom';
import { loadProposal, renderProposal, teardownProposal } from './proposal';
import {
  agentByName, chatConfigured, chatFor, errorText, githubConfigured, hooks, isBudgetCode, isReadOnlyError, jobsConfigured,
  state, type ChatMsg,
} from './state';
import type { ChatTurn, JobView } from './types';

const LIMITS = { maxMessages: 40, maxMessageChars: 8_000, maxTotalChars: 64_000 } as const; // claude.ts CHAT_LIMITS
const POLL_MS = 3_000; // never faster than 3 s

interface PaneUi {
  agent: string;
  log: HTMLElement;
  status: HTMLElement;
  textarea: HTMLTextAreaElement;
  send: HTMLButtonElement;
  stop: HTMLButtonElement;
  startJob: HTMLButtonElement;
  revert: HTMLButtonElement;
  reasonHost: HTMLElement;
  jobHost: HTMLElement;
  proposalHost: HTMLElement;
}

let ui: PaneUi | null = null;
const msgEls = new WeakMap<ChatMsg, HTMLElement>();

// ---------------------------------------------------------------- messages

function agentLabel(agent: string): string {
  return agent; // names are not translated (spec 8.2)
}

function paintMsg(m: ChatMsg, agent: string): HTMLElement {
  let node = msgEls.get(m);
  const body = el('p', { class: 'msg__body' }, m.text);
  const who = el('span', { class: 'msg__who' }, m.who === 'user' ? t('console.chat.you') : agentLabel(agent));
  const fresh = el('div', { class: `msg ${m.who === 'user' ? 'msg--user' : 'msg--agent'}${m.status === 'failed' ? ' msg--failed' : ''}` }, who, body);
  if (m.status === 'streaming') {
    fresh.setAttribute('aria-busy', 'true');
    fresh.setAttribute('aria-live', 'off');
  }
  if (m.error) {
    const err = el('p', { class: 'msg__error' }, m.error);
    if (m.who === 'user' && m.status === 'failed') {
      const retry = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.retry'));
      retry.addEventListener('click', () => retrySend(m));
      err.append(' ', retry);
    }
    fresh.append(err);
  }
  if (node) node.replaceWith(fresh);
  node = fresh;
  msgEls.set(m, node);
  return node;
}

/** Updates only the streaming text (no rebuild per token). */
function paintText(m: ChatMsg): void {
  const node = msgEls.get(m);
  const body = node?.querySelector('.msg__body');
  if (body) body.textContent = m.text;
}

function paintLog(agent: string): void {
  if (!ui) return;
  const list = chatFor(agent);
  ui.log.replaceChildren();
  if (list.length === 0) ui.log.append(el('p', { class: 'field__hint', 'data-empty': true }, t('console.chat.empty')));
  for (const m of list) ui.log.append(paintMsg(m, agent));
}

/** The history sent to the model: answered turns only, trimmed from the front to the server's limits. */
function buildHistory(agent: string, next: string): ChatTurn[] {
  const pairs: Array<[string, string]> = [];
  for (const m of chatFor(agent)) {
    if (m.who !== 'user' || !m.reply || m.reply.excluded) continue;
    const answer = m.reply.text.trim();
    if (!answer || (m.reply.status !== 'done' && m.reply.status !== 'stopped')) continue;
    pairs.push([m.text, m.reply.text.slice(0, LIMITS.maxMessageChars)]);
  }
  const size = () => pairs.reduce((n, [u, a]) => n + u.length + a.length, next.length);
  while (pairs.length > 0 && (pairs.length * 2 + 1 > LIMITS.maxMessages || size() > LIMITS.maxTotalChars)) pairs.shift();
  return [...pairs.flatMap(([u, a]): ChatTurn[] => [{ role: 'user', content: u }, { role: 'assistant', content: a }]), { role: 'user', content: next }];
}

function setStreamingUi(on: boolean): void {
  if (!ui) return;
  ui.send.hidden = on;
  ui.stop.hidden = !on;
  if (on) ui.stop.focus();
  else if (document.activeElement === ui.stop || document.activeElement === document.body) ui.textarea.focus();
}

async function sendMessage(text: string): Promise<void> {
  const agent = ui?.agent;
  if (!ui || !agent || state.streaming) return;
  const user: ChatMsg = { who: 'user', text, status: 'done' };
  const reply: ChatMsg = { who: 'agent', text: '', status: 'streaming' };
  user.reply = reply;
  const history = buildHistory(agent, text);
  const list = chatFor(agent);
  list.push(user, reply);
  paintLog(agent);
  ui.status.textContent = t('console.chat.writing', { name: agent });
  const controller = new AbortController();
  state.streaming = { agent, controller };
  setStreamingUi(true);
  refreshPaneControls();
  try {
    const end = await streamChat(agent, history, controller.signal, (delta) => {
      reply.text += delta;
      paintText(reply);
    });
    reply.status = 'done';
    if (end.stopReason === 'refusal') {
      reply.excluded = true;
      reply.error = t('console.chat.error.refusal');
    } else if (end.stopReason === 'max_tokens') {
      reply.error = t('console.chat.error.tooLong');
    }
    if (ui?.agent === agent) ui.status.textContent = reply.error ?? t('console.chat.ready');
  } catch (e) {
    if (controller.signal.aborted) {
      reply.status = 'stopped';
      if (!reply.text.trim()) { reply.excluded = true; list.splice(list.indexOf(reply), 1); delete user.reply; }
      if (ui?.agent === agent) ui.status.textContent = t('console.chat.stopped');
    } else {
      list.splice(list.indexOf(reply), 1);
      delete user.reply;
      if (hooks.handleGate(e)) return;
      if (e instanceof ApiError && isBudgetCode(e.code)) {
        state.budget = e.code === 'budget_reached' ? { kind: 'month', until: null } : { kind: 'day' };
      }
      if (isReadOnlyError(e)) state.readOnly = true;
      user.status = 'failed';
      user.error = errorText(e, 'chat');
      if (reply.text.trim()) {
        // Part of a reply arrived before the error: keep it visible, never send it back.
        list.splice(list.indexOf(user) + 1, 0, { ...reply, status: 'failed', excluded: true });
      }
      if (ui?.agent === agent) {
        ui.status.textContent = user.error;
        if (!ui.textarea.value) { ui.textarea.value = text; state.drafts.set(agent, text); }
      }
    }
  } finally {
    if (state.streaming?.controller === controller) state.streaming = null;
    if (ui?.agent === agent) {
      paintLog(agent);
      setStreamingUi(false);
    }
    hooks.refreshControls();
  }
}

function retrySend(m: ChatMsg): void {
  const agent = ui?.agent;
  if (!agent || state.streaming) return;
  const list = chatFor(agent);
  const i = list.indexOf(m);
  if (i >= 0) list.splice(i, list[i + 1]?.excluded && list[i + 1]?.who === 'agent' ? 2 : 1);
  if (ui && ui.textarea.value === m.text) { ui.textarea.value = ''; state.drafts.delete(agent); }
  void sendMessage(m.text);
}

// ---------------------------------------------------------------- jobs

function jobStatusText(v: JobView | null, err: string | null): string {
  if (err) return err;
  if (!v) return t('console.job.starting');
  switch (v.status) {
    case 'queued': case 'running': return t('console.job.working', { name: v.agent });
    case 'proposal_ready': return t('console.job.ready');
    case 'done': return t('console.job.done');
    case 'paused': return t('console.job.paused');
    case 'stalled': return t('console.job.stalled');
    case 'error': if (v.error === 'disabled') return t('console.job.stopped'); // Z1: stopped by the kill switch
      return errorText(new ApiError(200, v.error === 'refusal' ? 'agent_error' : (v.error ?? 'agent_error')), 'job');
    default: return t('console.error.generic');
  }
}

function paintJob(): void {
  if (!ui) return;
  const j = state.job;
  ui.jobHost.replaceChildren();
  if (!j || j.agent !== ui.agent) return;
  const headingId = nextId('job-title');
  const box = el('section', { class: 'card stack', 'aria-labelledby': headingId },
    el('h3', { id: headingId }, t('console.job.title')),
    el('p', { role: 'status' }, jobStatusText(j.view, j.error)));
  const texts = (j.view?.events ?? []).filter((e) => e.type === 'text' || e.type === 'tool').slice(-6);
  if (texts.length) box.append(el('ol', { class: 'stack' }, ...texts.map((e) => el('li', {}, e.text))));
  if (j.view?.resumable) {
    const resume = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.job.resume'));
    resume.addEventListener('click', () => void startJob(j.view?.events.find((e) => e.type === 'status') ? '' : '', j.id));
    box.append(el('p', {}, resume));
  }
  ui.jobHost.append(box);
}

function stopPolling(): void {
  if (state.job?.timer) clearTimeout(state.job.timer);
  if (state.job) state.job.timer = null;
}

async function poll(): Promise<void> {
  const j = state.job;
  if (!j) return;
  j.timer = null;
  try {
    const v = await consoleCall<JobView>('GET', 'job', j.id);
    if (state.job !== j) return;
    j.view = v;
    j.error = null;
    if (v.status === 'proposal_ready' && v.proposal_id) {
      paintJob();
      await hooks.openProposal(v.proposal_id, j.agent);
      return;
    }
    if (v.status === 'queued' || v.status === 'running') j.timer = window.setTimeout(() => void poll(), POLL_MS);
  } catch (e) {
    if (state.job !== j) return;
    if (hooks.handleGate(e)) return;
    j.error = errorText(e, 'job');
    if (e instanceof ApiError && e.code === 'network') j.timer = window.setTimeout(() => void poll(), POLL_MS * 2);
  }
  paintJob();
}

async function startJob(task: string, resumeId?: string): Promise<void> {
  const agent = ui?.agent;
  if (!ui || !agent) return;
  stopPolling();
  state.job = { agent, id: '', view: null, timer: null, error: null };
  paintJob();
  refreshPaneControls();
  try {
    const body: Record<string, string> = { agent, task: task || t('console.job.resumeTask') };
    if (resumeId) body.resume_job_id = resumeId;
    const out = await consoleCall<{ job_id: string }>('POST', 'agent-job', undefined, body);
    if (!state.job || state.job.agent !== agent) return;
    state.job.id = out.job_id;
    if (!resumeId && ui?.agent === agent) { ui.textarea.value = ''; state.drafts.delete(agent); }
    state.job.timer = window.setTimeout(() => void poll(), POLL_MS);
  } catch (e) {
    if (hooks.handleGate(e)) return;
    if (e instanceof ApiError && isBudgetCode(e.code)) state.budget = e.code === 'budget_reached' ? { kind: 'month', until: null } : { kind: 'day' };
    if (isReadOnlyError(e)) state.readOnly = true;
    if (state.job) state.job.error = errorText(e, 'job');
  }
  paintJob();
  hooks.refreshControls();
}

// ---------------------------------------------------------------- revert

async function revertLast(): Promise<void> {
  const agent = ui?.agent;
  if (!ui || !agent) return;
  ui.revert.setAttribute('aria-busy', 'true');
  ui.revert.disabled = true;
  try {
    const out = await consoleCall<{ proposal_id: string }>('POST', 'revert', undefined, {});
    await hooks.openProposal(out.proposal_id, agent);
  } catch (e) {
    if (hooks.handleGate(e)) return;
    if (isReadOnlyError(e)) state.readOnly = true;
    if (ui) {
      ui.status.textContent = e instanceof ApiError && e.status === 404
        ? t('console.revert.none')
        : errorText(e, 'general');
    }
  } finally {
    if (ui) { ui.revert.removeAttribute('aria-busy'); ui.revert.disabled = false; }
    hooks.refreshControls();
  }
}

// ---------------------------------------------------------------- pane

/** Disabled state of Send, Start job and Revert, each with its visible reason (aria-describedby). */
export function refreshPaneControls(): void {
  if (!ui) return;
  ui.reasonHost.replaceChildren();
  const reason = (text: string): string => {
    const id = nextId('reason');
    ui!.reasonHost.append(el('p', { id, class: 'field__hint' }, text));
    return id;
  };
  let chatReason: string | null = null;
  if (state.offline) chatReason = reason(t('offline.banner'));
  else if (!chatConfigured()) chatReason = 'console-readonly';
  else if (state.budget) chatReason = 'console-budget';
  setDisabled(ui.send, chatReason);
  const jobBusy = state.job && state.job.agent === ui.agent && (!state.job.view || ['queued', 'running'].includes(state.job.view.status)) && !state.job.error;
  setDisabled(ui.startJob, chatReason ?? (!jobsConfigured() ? 'console-readonly' : null));
  ui.startJob.toggleAttribute('aria-busy', Boolean(jobBusy));
  if (jobBusy && !isDisabled(ui.startJob)) setDisabled(ui.startJob, reason(t('console.job.running')));
  setDisabled(ui.revert, state.offline ? chatReason : !githubConfigured() ? 'console-readonly' : null);
  // Point to banners only when they exist on the page.
  for (const b of [ui.send, ui.startJob, ui.revert]) {
    const id = b.getAttribute('aria-describedby');
    if (id && !document.getElementById(id)) setDisabled(b, reason(id === 'console-budget' ? t('console.budget.month.title') : t('console.readonly.title')));
  }
}

export function teardownPane(): void {
  teardownProposal();
  ui = null;
}

/** Builds the chat pane for an agent. Returns the root and the heading to focus. */
export function renderChatPane(agent: string, onBack: () => void): { root: HTMLElement; heading: HTMLElement } {
  teardownPane();
  const a = agentByName(agent)!;
  const headingId = nextId('chat-title');
  const heading = el('h2', { id: headingId, tabindex: -1 }, t('console.chat.title', { name: a.name }));
  const back = el('a', { class: 'back-link', href: '#', 'data-back': true }, t('console.agents.back'));
  back.addEventListener('click', (e) => { e.preventDefault(); onBack(); });

  const meta = el('dl', { class: 'agent-card__meta' },
    el('div', {}, el('dt', {}, t('console.agent.model')), el('dd', {}, a.model)),
    el('div', {}, el('dt', {}, t('console.agent.personality')), el('dd', {}, a.personality)),
    el('div', {}, el('dt', {}, t('console.agent.knowledge')), el('dd', {}, String(a.knowledge_files))));

  const log = el('div', { class: 'chat', role: 'log', 'aria-live': 'polite', 'aria-label': t('console.chat.log.label') });
  const status = el('p', { class: 'chat-status', role: 'status' });
  const inputId = nextId('composer');
  const textarea = el('textarea', { id: inputId, rows: 3, maxlength: LIMITS.maxMessageChars, 'data-composer': true, autocomplete: 'off', spellcheck: 'true' });
  textarea.value = state.drafts.get(agent) ?? '';
  textarea.addEventListener('input', () => state.drafts.set(agent, textarea.value));
  const send = el('button', { class: 'btn btn--primary', type: 'submit' }, t('console.chat.send'));
  const stop = el('button', { class: 'btn btn--secondary btn--stop', type: 'button', hidden: true }, t('console.chat.stop'));
  const form = el('form', { class: 'chat-composer', method: 'post', novalidate: true },
    el('label', { class: 'visually-hidden', for: inputId }, t('console.chat.input.label', { name: a.name })), textarea, send, stop);
  form.addEventListener('submit', (e) => {
    e.preventDefault(); // form-action 'none': nothing is ever submitted by the browser
    if (isDisabled(send) || state.streaming) return;
    const text = textarea.value.trim();
    if (!text) { textarea.focus(); return; }
    textarea.value = '';
    state.drafts.delete(agent);
    void sendMessage(text);
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
  });
  stop.addEventListener('click', () => state.streaming?.controller.abort());

  const startJobBtn = el('button', { class: 'btn btn--secondary', type: 'button' }, t('console.job.start'));
  startJobBtn.addEventListener('click', () => {
    if (isDisabled(startJobBtn)) return;
    const task = textarea.value.trim();
    if (!task) { status.textContent = t('console.job.needTask'); textarea.focus(); return; }
    void startJob(task);
  });
  const revert = el('button', { class: 'btn btn--ghost', type: 'button' }, t('console.revert.action'));
  revert.addEventListener('click', () => { if (!isDisabled(revert)) void revertLast(); });

  const reasonHost = el('div', {});
  const jobHost = el('div', {});
  const proposalHost = el('div', {});
  const root = el('section', { class: 'console__main', 'aria-labelledby': headingId },
    back, heading, meta, log, status, form, reasonHost,
    el('div', { class: 'cluster' }, startJobBtn, revert), jobHost, proposalHost);

  ui = { agent, log, status, textarea, send, stop, startJob: startJobBtn, revert, reasonHost, jobHost, proposalHost };
  paintLog(agent);
  if (state.streaming?.agent === agent) { send.hidden = true; stop.hidden = false; }
  paintJob();
  if (state.proposal && state.proposal.agent === agent) proposalHost.append(renderProposal(state.proposal).root);
  if (state.job?.agent === agent && state.job.id && !state.job.timer && state.job.view && ['queued', 'running'].includes(state.job.view.status)) {
    state.job.timer = window.setTimeout(() => void poll(), POLL_MS);
  }
  return { root, heading };
}

/** Shows (or refreshes) the proposal panel in the open pane and moves focus to it. */
export async function showProposal(id: string, agent: string): Promise<void> {
  try {
    state.proposal = await loadProposal(id, agent);
  } catch (e) {
    if (hooks.handleGate(e)) return;
    if (ui) ui.status.textContent = errorText(e, 'general');
    return;
  }
  if (!ui || ui.agent !== agent) return;
  const { root, focusTarget } = renderProposal(state.proposal);
  ui.proposalHost.replaceChildren(root);
  hooks.refreshControls();
  focusHeading(focusTarget);
}

/** Rebuilds the proposal panel only (after a decision), keeping the rest of the pane. */
export function repaintProposal(): HTMLElement | null {
  if (!ui) return null;
  ui.proposalHost.replaceChildren();
  if (!state.proposal || state.proposal.agent !== ui.agent) return null;
  const { root, focusTarget } = renderProposal(state.proposal);
  ui.proposalHost.append(root);
  return focusTarget;
}

export const paneAgent = (): string | null => ui?.agent ?? null;
