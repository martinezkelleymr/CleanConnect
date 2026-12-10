// Console page state and the shared contract between the gate (app.ts), the chat pane (chat.ts) and the proposal
// panel (proposal.ts). Everything here lives in page memory: no agent data, chat or diff is cached in storage, and a
// 401/403 on any call drops it (spec 8.1 "mid-visit changes").
import { t } from '../i18n/index';
import { ApiError } from './api';
import { tx } from './dom';
import type { AgentSummary, JobView, ProposalView, SessionInfo } from './types';

export interface ChatMsg {
  who: 'user' | 'agent';
  text: string;
  status: 'done' | 'streaming' | 'failed' | 'stopped';
  /** Error text shown with the message (already translated when set). */
  error?: string;
  /** For a user message: its reply. A failed user message has none. */
  reply?: ChatMsg;
  /** An agent message that must not go back to the model (a refusal, or an empty stop). */
  excluded?: boolean;
}

export type ProposalOutcome =
  | { kind: 'open' }
  | { kind: 'approved'; commitUrl: string | null; tokenExpiresSoon: boolean }
  | { kind: 'rejected' }
  | { kind: 'stale' };

export interface ProposalState {
  agent: string;
  view: ProposalView;
  outcome: ProposalOutcome;
  /** An approve/reject error shown next to the buttons (role="alert"). */
  error: string | null;
}

export interface JobState {
  agent: string;
  id: string;
  view: JobView | null;
  timer: number | null;
  error: string | null;
}

export type Screen = 'checking' | 'disabled' | 'signin' | 'forbidden' | 'mfa' | 'password' | 'console' | 'error';

export interface State {
  screen: Screen;
  session: SessionInfo | null;
  agents: AgentSummary[] | null;
  agentsError: boolean;
  selected: string | null;
  chats: Map<string, ChatMsg[]>;
  drafts: Map<string, string>;
  streaming: { agent: string; controller: AbortController } | null;
  job: JobState | null;
  proposal: ProposalState | null;
  /** A notice shown on the password screen (console.error.sessionEnded after a mid-visit expiry). */
  passwordNotice: string | null;
  mfaEnroll: boolean;
  offline: boolean;
  /** Set when a call answered chat_not_configured / github_not_configured / jobs_not_configured. */
  readOnly: boolean;
  /** Set from session.budget, or by a 429 budget_reached / token_budget_exhausted. */
  budget: { kind: 'month'; until: string | null } | { kind: 'day' } | null;
}

export const state: State = {
  screen: 'checking',
  session: null,
  agents: null,
  agentsError: false,
  selected: null,
  chats: new Map(),
  drafts: new Map(),
  streaming: null,
  job: null,
  proposal: null,
  passwordNotice: null,
  mfaEnroll: false,
  offline: typeof navigator !== 'undefined' && navigator.onLine === false,
  readOnly: false,
  budget: null,
};

/** Drops everything shown for the signed-in lead (a 401/403 mid-visit, or sign-out). */
export function dropConsoleData(): void {
  state.streaming?.controller.abort();
  state.streaming = null;
  if (state.job?.timer) clearTimeout(state.job.timer);
  state.job = null;
  state.session = null;
  state.agents = null;
  state.agentsError = false;
  state.selected = null;
  state.chats.clear();
  state.drafts.clear();
  state.proposal = null;
  state.readOnly = false;
  state.budget = null;
}

export const chatFor = (agent: string): ChatMsg[] => {
  let list = state.chats.get(agent);
  if (!list) { list = []; state.chats.set(agent, list); }
  return list;
};

export const agentByName = (name: string | null): AgentSummary | null =>
  (name && state.agents?.find((a) => a.name === name)) || null;

// ---------------------------------------------------------------- read-only and budget

export const chatConfigured = () => Boolean(state.session?.chat_configured) && !state.readOnly;
export const githubConfigured = () => Boolean(state.session?.github_configured) && !state.readOnly;
export const jobsConfigured = () => Boolean(state.session?.jobs_configured) && !state.readOnly;
export const isReadOnly = () => state.readOnly || Boolean(state.session?.read_only);

/** The budget banner state from the session action (monthly block flag, or today's spend over the cap). */
export function budgetFromSession(s: SessionInfo): State['budget'] {
  const b = s.budget;
  if (!b) return null;
  if (b.blocked_until) return { kind: 'month', until: b.blocked_until };
  const overSpend = b.daily_budget_cents > 0 && b.spent_cents_today >= b.daily_budget_cents;
  const overTokens = b.daily_token_backstop > 0 && b.tokens_today >= b.daily_token_backstop;
  return overSpend || overTokens ? { kind: 'day' } : null;
}

/** Approve touches only GitHub: a deploy happens unless every path is under docs/ (deploys.ts causesDeploy). */
export const causesDeploy = (paths: string[]) => paths.some((p) => !p.startsWith('docs/'));

// ---------------------------------------------------------------- error text (docs/03 section 4 codes)

const READ_ONLY_CODES = new Set(['chat_not_configured', 'github_not_configured', 'jobs_not_configured']);
export const isReadOnlyError = (e: unknown): e is ApiError => e instanceof ApiError && READ_ONLY_CODES.has(e.code);

export const isBudgetCode = (code: string) => code === 'budget_reached' || code === 'token_budget_exhausted';

/** The text for an error code in a given place. Unknown codes get console.error.generic; no server text is shown. */
export function errorText(e: unknown, where: 'chat' | 'approve' | 'job' | 'general'): string {
  if (!(e instanceof ApiError)) return t('console.error.generic');
  switch (e.code) {
    case 'network': return where === 'chat' ? t('console.chat.error.network') : tx('console.error.network', 'The connection dropped. Nothing was changed. Try again.');
    case 'rate_limited': return t('console.chat.error.rateLimited');
    case 'agent_busy': return tx('console.chat.error.busy', 'The agent is busy right now. Wait a minute, then try again.');
    case 'agent_timeout': return tx('console.chat.error.timeout', 'The agent took too long to answer. Try again, or start an agent job.');
    case 'approvals_exhausted': return t('console.counter.approvals.none');
    case 'deploy_budget_blocked': return t('console.counter.deploys.blocked');
    case 'github_auth': return t('console.error.githubAuth');
    case 'commit_failed': case 'github_unavailable': case 'github_not_found': case 'github_rate_limited': case 'path_protected':
      return t('console.error.commit');
    case 'chat_not_configured': case 'github_not_configured': case 'jobs_not_configured':
      return t('console.readonly.title');
    case 'budget_reached': return t('console.budget.month.title');
    case 'token_budget_exhausted': return t('console.budget.day.title');
    case 'retry_later': return tx('console.error.retryLater', 'The console is busy. Wait a few seconds, then try again.');
    default: return t('console.error.generic');
  }
}

// ---------------------------------------------------------------- hooks (filled by app.ts; avoids import cycles)

export const hooks = {
  /** A 401/403/503 gate answer: switches to the matching screen. Returns true when it handled the error. */
  handleGate: (_e: unknown): boolean => false,
  /** Re-reads state into the counters, banners and the disabled state of Send, Start job, Approve and Revert. */
  refreshControls: (): void => undefined,
  /** Shows the proposal panel for this id in the chat pane of `agent`. */
  openProposal: async (_id: string, _agent: string): Promise<void> => undefined,
  /** Rebuilds the chat pane (after a proposal or job change). */
  repaintPane: (): void => undefined,
};
