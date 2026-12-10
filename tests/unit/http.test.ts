// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  HttpError,
  assertSameOrigin,
  errorResponse,
  httpError,
  jsonResponse,
  readBodyBytes,
  readJsonBody,
  requireMethod,
  retryAfter,
  toResponse,
  guardError,
  unauthorized,
  withErrors,
} from '../../netlify/functions/_lib/http';

const SITE = 'https://cleanconnect.example';

/** Returns whatever the function throws, or undefined if it does not throw. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

function bodyStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

describe('HttpError', () => {
  it('keeps status, code and headers, and its message is the code only', () => {
    const e = new HttpError(429, 'rate_limited', { 'Retry-After': '30' });
    expect(e.status).toBe(429);
    expect(e.code).toBe('rate_limited');
    expect(e.message).toBe('rate_limited');
    expect(e.headers['Retry-After']).toBe('30');
    expect(Object.isFrozen(e.headers)).toBe(true);
  });

  it('refuses a status that is not 4xx or 5xx, and a code that is not snake_case', () => {
    expect(() => httpError(200, 'ok')).toThrow(TypeError);
    expect(() => httpError(302, 'moved')).toThrow(TypeError);
    expect(() => httpError(500.5, 'internal')).toThrow(TypeError);
    expect(() => httpError(400, 'Bad Input')).toThrow(TypeError);
    expect(() => httpError(400, 'x')).toThrow(TypeError);
    expect(() => httpError(400, '../etc')).toThrow(TypeError);
  });

  it('guardError() maps a guard failure, with the Bearer challenge only on 401', () => {
    const unauth = guardError({ status: 401, code: 'invalid_token' });
    expect(unauth).toMatchObject({ status: 401, code: 'invalid_token' });
    expect(unauth.headers['WWW-Authenticate']).toBe('Bearer');
    const denied = guardError({ status: 403, code: 'mfa_required' });
    expect(denied).toMatchObject({ status: 403, code: 'mfa_required' });
    expect(denied.headers['WWW-Authenticate']).toBeUndefined();
    expect(guardError({ status: 503, code: 'auth_unavailable' }).status).toBe(503);
  });

  it('unauthorized() adds the Bearer challenge', () => {
    const e = unauthorized('invalid_token');
    expect(e.status).toBe(401);
    expect(e.headers['WWW-Authenticate']).toBe('Bearer');
  });
});

describe('jsonResponse and errorResponse', () => {
  it('sends JSON with no-store and a request id', async () => {
    const res = jsonResponse({ ok: true }, { status: 201 });
    expect(res.status).toBe(201);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('uses the { error: code } envelope and nothing else', async () => {
    const res = errorResponse(409, 'stale_proposal', { requestId: 'req-1' });
    expect(res.status).toBe(409);
    expect(res.headers.get('x-request-id')).toBe('req-1');
    expect(await res.json()).toEqual({ error: 'stale_proposal' });
  });
});

describe('toResponse', () => {
  it('maps an HttpError to its status, code and headers', async () => {
    const res = toResponse(httpError(429, 'approvals_exhausted', retryAfter(12)), 'rid');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
    expect(await res.json()).toEqual({ error: 'approvals_exhausted' });
  });

  it('turns any other error into 500 internal and never returns or logs its message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = 'sk-ant-api03-LEAKED-VALUE and a stripe body';
    const res = toResponse(new Error(secret), 'rid-2');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('{"error":"internal"}');
    expect(text).not.toContain('LEAKED');
    const logged = spy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('rid-2');
    expect(logged).toContain('Error');
    expect(logged).not.toContain('LEAKED');
    expect(logged).not.toContain('sk-ant');
    spy.mockRestore();
  });

  it('handles a thrown non-Error value the same way', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = toResponse('plain string with token=abc');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(spy.mock.calls.join(' ')).not.toContain('token=abc');
    spy.mockRestore();
  });
});

describe('withErrors', () => {
  it('converts a throw into the envelope and adds a request id to every response', async () => {
    const handler = withErrors(async () => {
      throw httpError(403, 'forbidden');
    });
    const res = await handler(new Request('https://x.test/api/a'));
    expect(res.status).toBe(403);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('keeps a successful response and adds no-store when missing', async () => {
    const handler = withErrors(() => new Response('plain', { status: 200 }));
    const res = await handler(new Request('https://x.test/'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(await res.text()).toBe('plain');
  });
});

describe('requireMethod', () => {
  it('passes the expected method and returns 405 with Allow otherwise', () => {
    expect(() => requireMethod(new Request('https://x.test/', { method: 'POST' }), 'POST')).not.toThrow();
    try {
      requireMethod(new Request('https://x.test/'), 'POST');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(405);
      expect((err as HttpError).headers.Allow).toBe('POST');
    }
  });
});

describe('readBodyBytes', () => {
  it('returns the bytes when the body is within the cap', async () => {
    const req = new Request('https://x.test/', { method: 'POST', body: 'hello' });
    const bytes = await readBodyBytes(req, 10);
    expect(new TextDecoder().decode(bytes)).toBe('hello');
  });

  it('refuses a declared Content-Length over the cap before reading (413)', async () => {
    const req = new Request('https://x.test/', {
      method: 'POST',
      headers: { 'content-length': '999999' },
      body: 'x',
    });
    await expect(readBodyBytes(req, 1024)).rejects.toMatchObject({ status: 413, code: 'payload_too_large' });
  });

  it('counts a streamed body and refuses it when it grows past the cap (413)', async () => {
    const stream = bodyStream(['aaaaaaaa', 'bbbbbbbb', 'cccccccc']); // 24 bytes, no Content-Length
    const req = new Request('https://x.test/', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    await expect(readBodyBytes(req, 16)).rejects.toMatchObject({ status: 413 });
  });

  it('returns empty bytes for a request with no body', async () => {
    const bytes = await readBodyBytes(new Request('https://x.test/', { method: 'POST' }), 16);
    expect(bytes.byteLength).toBe(0);
  });

  it('rejects a bogus Content-Length (400)', async () => {
    const req = new Request('https://x.test/', { method: 'POST', headers: { 'content-length': 'abc' }, body: 'x' });
    await expect(readBodyBytes(req, 16)).rejects.toMatchObject({ status: 400 });
  });
});

describe('readJsonBody', () => {
  it('parses a JSON body with the right content type', async () => {
    const req = new Request('https://x.test/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: 1 }),
    });
    expect(await readJsonBody(req)).toEqual({ a: 1 });
  });

  it('refuses a wrong content type, an empty body and invalid JSON with 400 invalid_input', async () => {
    const wrongType = new Request('https://x.test/', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    const empty = new Request('https://x.test/', { method: 'POST', headers: { 'content-type': 'application/json' } });
    const broken = new Request('https://x.test/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    for (const req of [wrongType, empty, broken]) {
      await expect(readJsonBody(req)).rejects.toMatchObject({ status: 400, code: 'invalid_input' });
    }
  });

  it('applies the 16 KB default cap (413)', async () => {
    const big = JSON.stringify({ s: 'x'.repeat(20_000) });
    const req = new Request('https://x.test/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    await expect(readJsonBody(req)).rejects.toMatchObject({ status: 413 });
  });
});

describe('assertSameOrigin', () => {
  it('lets GET and HEAD through without checks', () => {
    expect(() => assertSameOrigin(new Request(`${SITE}/api/x`, { method: 'GET' }), SITE)).not.toThrow();
    expect(() => assertSameOrigin(new Request(`${SITE}/api/x`, { method: 'HEAD' }), SITE)).not.toThrow();
  });

  it('accepts a POST from our origin with same-origin or no Sec-Fetch-Site', () => {
    const a = new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: SITE, 'sec-fetch-site': 'same-origin' } });
    const b = new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: SITE } });
    expect(() => assertSameOrigin(a, SITE)).not.toThrow();
    expect(() => assertSameOrigin(b, SITE)).not.toThrow();
  });

  it('refuses a POST with a missing, foreign or subdomain Origin (403 csrf_failed)', () => {
    const cases = [
      new Request(`${SITE}/api/x`, { method: 'POST' }),
      new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: 'https://evil.example' } }),
      new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: 'https://sub.cleanconnect.example' } }),
      new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: 'http://cleanconnect.example' } }),
    ];
    for (const req of cases) {
      expect(thrown(() => assertSameOrigin(req, SITE))).toMatchObject({ status: 403, code: 'csrf_failed' });
    }
  });

  it('refuses a POST whose Sec-Fetch-Site is cross-site even with a matching Origin', () => {
    const req = new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: SITE, 'sec-fetch-site': 'cross-site' } });
    expect(thrown(() => assertSameOrigin(req, SITE))).toMatchObject({ code: 'csrf_failed' });
  });

  it('rejects an expected origin that is not a bare origin (a config bug)', () => {
    const req = new Request(`${SITE}/api/x`, { method: 'POST', headers: { origin: SITE } });
    expect(() => assertSameOrigin(req, `${SITE}/console`)).toThrow(TypeError);
    expect(() => assertSameOrigin(req, 'not a url')).toThrow();
  });
});
