// The monthly deploy counter for Approve (docs/04 sections 3.4 and 6, Netlify Free plan D3): warn at 15, block at
// 18 production deploys a month. Kept in the `budgets` Blobs store under `deploys/<YYYY-MM>` (UTC month).
//
// A slot is RESERVED with a compare-and-swap before the commit (two Approves at 17 cannot both pass) and RELEASED if
// the commit fails. A proposal that only touches docs/** does not deploy (netlify.toml `ignore` skips it), so it
// takes no slot. The lead's override is not offered here: a blocked month stays blocked (stricter; see hand-off).

import type { BlobStore } from './common';
import { ConsoleError, STRONG, nextUtcMonthStart, secondsUntil, updateJSON, utcMonthKey } from './common';

export const DEPLOY_WARN_AT = 15;
export const DEPLOY_LIMIT = 18;

interface DeployCounter { count: number }

const key = (now: number) => `deploys/${utcMonthKey(now)}`;
const asCount = (v: unknown) => {
  const c = (v && typeof v === 'object' ? (v as Partial<DeployCounter>).count : 0);
  return typeof c === 'number' && Number.isSafeInteger(c) && c >= 0 ? c : 0;
};

/** True when committing these paths makes Netlify build: anything outside docs/. */
export function causesDeploy(paths: readonly string[]): boolean {
  return paths.some((p) => !p.startsWith('docs/'));
}

export async function deploysThisMonth(store: BlobStore, now: number): Promise<number> {
  return asCount(await store.get(key(now), STRONG));
}

/** Reserves one deploy. Throws 429 deploy_budget_blocked at the limit (Retry-After: the next UTC month). */
export async function reserveDeploy(store: BlobStore, now: number): Promise<number> {
  let blocked = false;
  const next = await updateJSON<DeployCounter>(store, key(now), (cur) => {
    const n = asCount(cur);
    if (n >= DEPLOY_LIMIT) { blocked = true; return undefined; }
    blocked = false;
    return { count: n + 1 };
  });
  if (blocked) throw new ConsoleError(429, 'deploy_budget_blocked', { retryAfterSeconds: secondsUntil(now, nextUtcMonthStart(now)) });
  return asCount(next);
}

/** Gives a reserved slot back after a failed commit. */
export async function releaseDeploy(store: BlobStore, now: number): Promise<void> {
  await updateJSON<DeployCounter>(store, key(now), (cur) => {
    const n = asCount(cur);
    return n > 0 ? { count: n - 1 } : undefined;
  });
}
