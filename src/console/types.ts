// Response shapes of /api/console/* and /api/agent-chat (docs/03 section 4). Declared here, not imported from
// netlify/functions: the console bundle may import only src/console, src/auth and src/i18n (PP4).

export interface BudgetInfo {
  tokens_today: number;
  spent_cents_today: number;
  daily_budget_cents: number;
  daily_token_backstop: number;
  estimated_month_cents: number;
  blocked_until: string | null;
  daily_resets_at: string;
}

export interface SessionInfo {
  user_id: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  approvals_left_today: number;
  approvals_per_day: number;
  deploys_this_month: number;
  deploy_warn_at: number;
  deploy_limit: number;
  chat_configured: boolean;
  github_configured: boolean;
  jobs_configured: boolean;
  read_only: boolean;
  budget: BudgetInfo;
}

export interface AgentSummary {
  name: string;
  description: string;
  model: string;
  personality: string;
  knowledge_files: number;
}

export interface DiffLine { type: 'context' | 'add' | 'del'; text: string; old?: number; new?: number; flags?: string[] }
export interface DiffHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
export interface FileDiff {
  path: string;
  action: 'create' | 'update' | 'delete';
  hunks: DiffHunk[];
  added: number;
  removed: number;
  flags: string[];
  truncated: boolean;
}

export type ProposalStatus = 'pending' | 'committing' | 'committed' | 'rejected' | 'stale';

export interface ProposalView {
  id: string;
  agent: string;
  model_id: string;
  summary: string;
  base_sha: string;
  status: ProposalStatus;
  content_hash: string;
  created_at: string;
  commit_sha: string | null;
  commit_url: string | null;
  files: Array<{ path: string; action: 'create' | 'update' | 'delete'; diff: FileDiff; text: string }>;
}

export type JobStatus = 'queued' | 'running' | 'paused' | 'proposal_ready' | 'done' | 'error' | 'stalled';

export interface JobView {
  id: string;
  agent: string;
  status: JobStatus;
  events: Array<{ t: string; type: 'status' | 'text' | 'tool' | 'proposal' | 'error'; text: string }>;
  proposal_id: string | null;
  error: string | null;
  updated_at: string;
  resumable: boolean;
}

export interface ApproveResult {
  commit_sha: string;
  commit_url: string;
  already_committed: boolean;
  approvals_left_today: number;
  deploys_this_month: number;
  github_token_expires_soon: boolean;
}

export interface ChatTurn { role: 'user' | 'assistant'; content: string }
