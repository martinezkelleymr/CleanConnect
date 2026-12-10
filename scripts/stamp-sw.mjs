#!/usr/bin/env node
// Replaces the build-id token in dist/sw.js (owner: Nell, source: Piper's public/sw.js).
// The worker source has `const BUILD_ID = '__BUILD_ID__';`. This script writes the commit (Netlify COMMIT_REF)
// or, when that is missing, a timestamp, so every deploy gets its own cache names (docs/06 W7).
// Usage: node scripts/stamp-sw.mjs [--dist <dir>] [--commit <ref>] [--now <ms>]
// Reads no secret. Fails (exit 1) when dist/sw.js is missing, the token is missing, or the ref is malformed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';

export const TOKEN = '__BUILD_ID__';
// A commit SHA or a branch-safe deploy id only. Anything else would be written into JS source.
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function buildIdFrom({ commit, now }) {
  const ref = (commit ?? '').trim();
  if (ref !== '') {
    if (!REF_RE.test(ref)) throw new Error('COMMIT_REF has characters that are not allowed in a build id.');
    return ref.slice(0, 40);
  }
  return `t${Math.floor(now).toString(36)}`;
}

// Returns the stamped text; throws when the token is absent (a stale or wrong file).
export function stampSource(source, buildId) {
  const count = source.split(TOKEN).length - 1;
  if (count === 0) throw new Error(`dist/sw.js has no ${TOKEN} token; nothing to stamp.`);
  return source.split(TOKEN).join(buildId);
}

export function stampServiceWorker({ dist, commit, now = Date.now() }) {
  const file = join(dist, 'sw.js');
  if (!existsSync(file)) throw new Error('dist/sw.js is missing; run vite build first.');
  const buildId = buildIdFrom({ commit, now });
  const stamped = stampSource(readFileSync(file, 'utf8'), buildId);
  if (stamped.includes(TOKEN)) throw new Error('the build-id token survived stamping.');
  writeFileSync(file, stamped, 'utf8');
  return buildId;
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const args = process.argv.slice(2);
  const dist = argValue(args, '--dist') ?? join(here, '..', 'dist');
  const commit = argValue(args, '--commit') ?? process.env.COMMIT_REF;
  const nowArg = argValue(args, '--now');
  try {
    const id = stampServiceWorker({ dist, commit, now: nowArg ? Number(nowArg) : Date.now() });
    console.log(`stamp-sw: dist/sw.js build id ${id}`);
  } catch (err) {
    console.error(`stamp-sw: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
