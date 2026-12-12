// The console's only network code. Every call goes to this origin (/api/console/*, /api/agent-chat); Claude and
// GitHub are reached only by the Netlify Functions. The browser holds two credentials:
//   - the Supabase access token (Authorization: Bearer), read from supabase-js for each call;
//   - the console CSRF token (X-Console-CSRF), returned ONLY by the login action and kept in this module's memory.
//     It is never written to storage (W2-2). It is sent on every console route, GET included (W2-2(c)). There is no
//     console password: the console calls login itself once the super_admin is signed in, after a reload, and after
//     the console session ends.
// The console cookie (__Host-cc_console, HttpOnly) is sent by the browser with credentials: 'same-origin'.
import { getSupabase } from '../auth/client';
import type { ChatTurn } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: Record<string, unknown>;
  readonly retryAfter: number | null;
  constructor(status: number, code: string, data: Record<string, unknown> = {}, retryAfter: number | null = null) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
    this.retryAfter = retryAfter;
  }
}

const CODE_RE = /^[a-z][a-z_]{1,39}$/;
let csrf: string | null = null;

export const hasCsrf = (): boolean => csrf !== null;
export function clearCsrf(): void { csrf = null; }

async function accessToken(refresh: boolean): Promise<string | null> {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    if (refresh) {
      const { data } = await sb.auth.refreshSession();
      return data.session?.access_token ?? null;
    }
    const { data } = await sb.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function headersFor(json: boolean, refresh: boolean): Promise<Headers> {
  const h = new Headers({ accept: 'application/json' });
  const token = await accessToken(refresh);
  if (token) h.set('authorization', `Bearer ${token}`);
  if (csrf) h.set('x-console-csrf', csrf);
  if (json) h.set('content-type', 'application/json');
  return h;
}

/** Reads an error body ({ error, ...data }) without trusting it: only a well-formed code is kept. */
async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try { body = await res.json(); } catch { /* not JSON (for example a static 404 page) */ }
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const code = typeof obj.error === 'string' && CODE_RE.test(obj.error) ? obj.error : res.status === 404 ? 'not_found' : 'internal';
  const ra = Number(res.headers.get('retry-after'));
  const { error: _ignored, ...data } = obj;
  return new ApiError(res.status, code, data, Number.isFinite(ra) && ra > 0 ? ra : null);
}

/** A 401 from the Supabase guard (not the console gate): refresh the access token once and repeat. */
const isTokenProblem = (e: ApiError) => e.status === 401 && e.code !== 'console_session_required';

async function send(method: string, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const once = async (refresh: boolean) => {
    try {
      return await fetch(path, {
        method,
        headers: await headersFor(body !== undefined, refresh),
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ApiError(0, 'network');
    }
  };
  let res = await once(false);
  if (res.status === 401) {
    const err = await toApiError(res.clone());
    if (isTokenProblem(err) && getSupabase()) res = await once(true);
  }
  return res;
}

/** JSON call to /api/console/<action>[/<id>]. Throws ApiError on any non-2xx answer. */
export async function consoleCall<T>(method: 'GET' | 'POST', action: string, id?: string, body?: unknown): Promise<T> {
  const path = `/api/console/${encodeURIComponent(action)}${id ? `/${encodeURIComponent(id)}` : ''}`;
  const res = await send(method, path, method === 'POST' ? (body ?? {}) : undefined);
  if (!res.ok) {
    const err = await toApiError(res);
    if (err.code === 'console_session_required' || err.code === 'csrf_failed') csrf = null;
    throw err;
  }
  if (res.status === 204) return null as T;
  try { return (await res.json()) as T; } catch { throw new ApiError(res.status, 'internal'); }
}

/** Opens a console session (cookie + CSRF token) for the signed-in super_admin. The token is kept in memory only. */
export async function login(): Promise<{ idle_expires_at: string; absolute_expires_at: string }> {
  csrf = null;
  const out = await consoleCall<{ csrf?: unknown; idle_expires_at: string; absolute_expires_at: string }>('POST', 'login');
  if (typeof out?.csrf !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(out.csrf)) throw new ApiError(500, 'internal');
  csrf = out.csrf;
  return { idle_expires_at: out.idle_expires_at, absolute_expires_at: out.absolute_expires_at };
}

export interface StreamEnd { stopReason: string | null }

/**
 * POST /api/agent-chat and read the SSE stream: data:{"text"} ... data:{"done":true,"stop_reason"} or
 * data:{"error":code} (agent_busy, agent_timeout, agent_error, budget_reached arrive in-band in a 200 stream).
 * onText receives each text delta. Throws ApiError for HTTP errors and in-band errors; AbortError on Stop.
 */
export async function streamChat(agent: string, messages: ChatTurn[], signal: AbortSignal, onText: (delta: string) => void): Promise<StreamEnd> {
  const res = await send('POST', '/api/agent-chat', { agent, messages }, signal);
  if (!res.ok) {
    const err = await toApiError(res);
    if (err.code === 'console_session_required' || err.code === 'csrf_failed') csrf = null;
    throw err;
  }
  if (!res.body) throw new ApiError(0, 'network');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); } catch (err) {
        if (signal.aborted) throw err;
        throw new ApiError(0, 'network');
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let ev: unknown;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (!ev || typeof ev !== 'object') continue;
          const o = ev as Record<string, unknown>;
          if (typeof o.text === 'string') onText(o.text);
          else if (o.done === true) return { stopReason: typeof o.stop_reason === 'string' ? o.stop_reason : null };
          else if (typeof o.error === 'string') throw new ApiError(200, CODE_RE.test(o.error) ? o.error : 'agent_error');
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  // The stream closed without a done or error event: the connection dropped.
  throw new ApiError(0, 'network');
}
