// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  type CounterRecord,
  type CounterStore,
  type LimitRule,
  RULES,
  enforce,
  ipSubject,
  nextNyMidnight,
  nyDay,
  peek,
  recordFailure,
  take,
  userSubject,
} from '../../netlify/functions/_lib/ratelimit';
import { HttpError } from '../../netlify/functions/_lib/http';

// In-memory stand-in for the Blobs store: etag = version number, create-only when etag is undefined.
function memoryStore() {
  const data = new Map<string, { record: CounterRecord; version: number }>();
  const stats = { writes: 0, reads: 0 };
  const store: CounterStore & { data: typeof data; stats: typeof stats } = {
    data,
    stats,
    async read(key) {
      stats.reads += 1;
      const e = data.get(key);
      return e ? { record: { ...e.record }, etag: String(e.version) } : null;
    },
    async write(key, record, etag) {
      const e = data.get(key);
      if (etag === undefined) {
        if (e) return false;
        data.set(key, { record, version: 1 });
      } else {
        if (!e || String(e.version) !== etag) return false;
        data.set(key, { record, version: e.version + 1 });
      }
      stats.writes += 1;
      return true;
    },
  };
  return store;
}

const USER = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
const T0 = Date.parse('2026-12-10T15:00:00Z'); // 10:00 in New York, inside one hour window

describe('take (fixed window)', () => {
  it('allows up to the limit, then refuses with a wait and no write', async () => {
    const store = memoryStore();
    const rule = RULES.chatMessage; // 30 per hour
    const subject = userSubject(USER);
    for (let i = 0; i < 30; i += 1) {
      const d = await take(store, rule, subject, T0);
      expect(d.allowed).toBe(true);
      expect(d.count).toBe(i + 1);
    }
    const writesBefore = store.stats.writes;
    const refused = await take(store, rule, subject, T0);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(store.stats.writes).toBe(writesBefore); // a refusal does not count
  });

  it('starts a fresh count in the next window', async () => {
    const store = memoryStore();
    const subject = userSubject(USER);
    for (let i = 0; i < 30; i += 1) await take(store, RULES.chatMessage, subject, T0);
    expect((await take(store, RULES.chatMessage, subject, T0)).allowed).toBe(false);
    const nextHour = T0 + 3600_000;
    expect((await take(store, RULES.chatMessage, subject, nextHour)).allowed).toBe(true);
  });

  it('keeps subjects apart', async () => {
    const store = memoryStore();
    const a = userSubject(USER);
    const b = userSubject('11111111-2222-4333-8444-555555555555');
    for (let i = 0; i < 10; i += 1) await take(store, RULES.bookingCreate, a, T0);
    expect((await take(store, RULES.bookingCreate, a, T0)).allowed).toBe(false);
    expect((await take(store, RULES.bookingCreate, b, T0)).allowed).toBe(true);
  });

  it('retries a lost race and still counts once', async () => {
    const store = memoryStore();
    const subject = userSubject(USER);
    const key = `${RULES.approval.bucket}:${nyDay(T0)}:${subject}`;
    // Another request writes the key between our read and our write.
    const realWrite = store.write.bind(store);
    let raced = false;
    store.write = async (k, record, etag) => {
      if (!raced && k === key) {
        raced = true;
        await realWrite(k, { count: 1, windowEnd: record.windowEnd, lockedUntil: 0 }, etag);
        return false;
      }
      return realWrite(k, record, etag);
    };
    const d = await take(store, RULES.approval, subject, T0);
    expect(d.allowed).toBe(true);
    expect(d.count).toBe(2); // the other request's 1, plus ours
  });

  it('fails closed with 503 retry_later when the store throws, without the store message', async () => {
    const store: CounterStore = {
      read: async () => {
        throw new Error('blobs 500: token=SECRET-IN-MESSAGE');
      },
      write: async () => true,
    };
    const err = await take(store, RULES.chatMessage, userSubject(USER), T0).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 503, code: 'retry_later' });
    expect(String((err as Error).message)).not.toContain('SECRET');
  });
});

describe('peek', () => {
  it('reads without writing', async () => {
    const store = memoryStore();
    const subject = userSubject(USER);
    await take(store, RULES.chatMessage, subject, T0);
    const writes = store.stats.writes;
    const d = await peek(store, RULES.chatMessage, subject, T0);
    expect(d).toMatchObject({ allowed: true, count: 1 });
    expect(store.stats.writes).toBe(writes);
  });
});

describe('failure counter with lockout (generic; no rule uses it since the console password was removed)', () => {
  const subject = userSubject(USER);
  // The shape the console password failures used: 5 per 15 min, then a 15 min lock.
  const rule: LimitRule = { bucket: 'test-fail', limit: 5, window: { kind: 'seconds', seconds: 900 }, lockSeconds: 900 };

  it('locks on the fifth failure for the full lock period', async () => {
    const store = memoryStore();
    for (let i = 1; i <= 4; i += 1) {
      const d = await recordFailure(store, rule, subject, T0);
      expect(d.allowed).toBe(true);
    }
    const fifth = await recordFailure(store, rule, subject, T0);
    expect(fifth.allowed).toBe(false);
    expect(fifth.retryAfterSeconds).toBe(900);
  });

  it('stays locked for 15 minutes even after the window boundary would have reset the count', async () => {
    const store = memoryStore();
    // Failures at 14:50 (window 1 for 15 min aligned to the clock). The lock runs 15 min from the fifth failure.
    const fifthAt = T0 + 14 * 60_000 + 50_000;
    for (let i = 0; i < 5; i += 1) await recordFailure(store, rule, subject, fifthAt);
    const d = await peek(store, rule, subject, fifthAt + 60_000);
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSeconds).toBeGreaterThanOrEqual(830);
    expect(d.retryAfterSeconds).toBeLessThanOrEqual(840);
    const later = await peek(store, rule, subject, fifthAt + 900_000 + 1000);
    expect(later.allowed).toBe(true);
  });

  it('peek refuses a locked subject without counting', async () => {
    const store = memoryStore();
    for (let i = 0; i < 5; i += 1) await recordFailure(store, rule, subject, T0);
    expect((await peek(store, rule, subject, T0 + 10_000)).allowed).toBe(false);
  });
});

describe('console login limit (no password: every login counts)', () => {
  it('allows 10 logins per 15 minutes per user and per IP, then refuses without a lock', async () => {
    const store = memoryStore();
    for (const rule of [RULES.consoleLoginUser, RULES.consoleLoginIp]) {
      expect(rule).toMatchObject({ limit: 10, window: { kind: 'seconds', seconds: 900 } });
      expect(rule).not.toHaveProperty('lockSeconds');
    }
    const subject = userSubject(USER);
    for (let i = 0; i < 10; i += 1) expect((await take(store, RULES.consoleLoginUser, subject, T0)).allowed).toBe(true);
    const eleventh = await take(store, RULES.consoleLoginUser, subject, T0 + 60_000);
    expect(eleventh.allowed).toBe(false);
    expect(eleventh.retryAfterSeconds).toBe(840);
    expect((await take(store, RULES.consoleLoginUser, subject, T0 + 900_000 + 1000)).allowed).toBe(true);
  });
});

describe('New York day windows', () => {
  it('nyDay uses the New York calendar, not UTC', () => {
    // 2026-12-11T03:00Z is still 2026-12-10 in New York (22:00 EST).
    expect(nyDay(Date.parse('2026-12-11T03:00:00Z'))).toBe('2026-12-10');
    expect(nyDay(Date.parse('2026-12-11T05:00:00Z'))).toBe('2026-12-11');
  });

  it('nextNyMidnight finds the New York midnight to the second', () => {
    // 23:59:30 EST on 2026-12-10 is 04:59:30Z on 2026-12-11; midnight is 05:00:00Z.
    const next = nextNyMidnight(Date.parse('2026-12-11T04:59:30Z'));
    expect(new Date(next).toISOString()).toBe('2026-12-11T05:00:00.000Z');
  });

  it('nextNyMidnight is DST-aware (New York midnight after the March change is 04:00Z)', () => {
    const next = nextNyMidnight(Date.parse('2026-03-08T12:00:00Z'));
    expect(new Date(next).toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('approvals: 5 per New York day, the sixth is refused until New York midnight', async () => {
    const store = memoryStore();
    const subject = userSubject(USER);
    const late = Date.parse('2026-12-11T04:59:30Z'); // 23:59:30 New York
    for (let i = 0; i < 5; i += 1) expect((await take(store, RULES.approval, subject, late)).allowed).toBe(true);
    const sixth = await take(store, RULES.approval, subject, late);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSeconds).toBe(30);
    // One second after midnight, a new day.
    expect((await take(store, RULES.approval, subject, Date.parse('2026-12-11T05:00:01Z'))).allowed).toBe(true);
  });
});

describe('enforce', () => {
  it('throws 429 with the caller code and Retry-After when refused', async () => {
    const store = memoryStore();
    const subject = userSubject(USER);
    for (let i = 0; i < 5; i += 1) await take(store, RULES.approval, subject, T0);
    const d = await take(store, RULES.approval, subject, T0);
    let caught: unknown;
    try {
      enforce(d, 'approvals_exhausted');
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ status: 429, code: 'approvals_exhausted' });
    expect(Number((caught as HttpError).headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });

  it('does nothing when allowed', async () => {
    const store = memoryStore();
    const d = await take(store, RULES.approval, userSubject(USER), T0);
    expect(() => enforce(d, 'approvals_exhausted')).not.toThrow();
  });
});

describe('subjects', () => {
  it('userSubject accepts only a UUID and lowercases it', () => {
    expect(userSubject(USER.toUpperCase())).toBe(`u:${USER}`);
    expect(() => userSubject('not-a-uuid')).toThrow(TypeError);
    expect(() => userSubject('')).toThrow(TypeError);
    expect(() => userSubject(`${USER};drop`)).toThrow(TypeError);
  });

  it('ipSubject hashes the address and never keeps it', async () => {
    const s = await ipSubject('203.0.113.7');
    expect(s).toMatch(/^ip:[0-9a-f]{32}$/);
    expect(s).not.toContain('203.0.113.7');
    expect(await ipSubject(' 203.0.113.7 ')).toBe(s);
    expect(await ipSubject('203.0.113.8')).not.toBe(s);
  });

  it('ipSubject refuses an empty or oversized value', async () => {
    await expect(ipSubject('   ')).rejects.toThrow(TypeError);
    await expect(ipSubject('x'.repeat(65))).rejects.toThrow(TypeError);
  });
});
