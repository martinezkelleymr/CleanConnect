#!/usr/bin/env node
// Prints a scrypt hash for CONSOLE_PASSWORD_HASH (decision D8; docs/04 section 3.1).
// Format: scrypt$N$r$p$<salt base64>$<hash base64>, N=2^17, r=8, p=1, 16-byte random salt, 32-byte key.
// netlify/functions/_lib/console/cookie.ts verifyPassword() checks the same format in constant time.
//
// Usage (the password is read from the terminal without echo, or from stdin; never pass it as an argument,
// so it stays out of shell history and the process list):
//   node scripts/hash-console-password.mjs
//   netlify env:set CONSOLE_PASSWORD_HASH "<printed value>" --scope functions --context production --secret
// The console password must be at least 20 random characters from a password manager and used nowhere else (06 §16).

import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { stdin, stdout, stderr } from 'node:process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PARAMS = { N: 2 ** 17, r: 8, p: 1 };
export const MIN_LENGTH = 20;

export function hashPassword(password, salt = randomBytes(16), params = PARAMS) {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, 32, { ...params, maxmem: 128 * params.N * params.r * 2 }, (err, key) => {
      if (err) return reject(err);
      resolve(`scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64')}$${key.toString('base64')}`);
    });
  });
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    let buf = '';
    if (!stdin.isTTY) {
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => { buf += c; });
      stdin.on('end', () => resolve(buf.replace(/\r?\n$/, '')));
      stdin.on('error', reject);
      return;
    }
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stderr.write('\n'); return resolve(buf); }
        if (c === '\u0003') { stdin.setRawMode(false); stderr.write('\n'); process.exit(130); }
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on('data', onData);
    stdin.resume();
  });
}

async function main() {
  const pw = await readHidden('Console password (hidden): ');
  if (pw.length < MIN_LENGTH) {
    stderr.write(`hash-console-password: the password must be at least ${MIN_LENGTH} characters (docs/06 section 16).\n`);
    process.exit(1);
  }
  if (stdin.isTTY) {
    const again = await readHidden('Repeat: ');
    if (again !== pw) { stderr.write('hash-console-password: the two entries differ.\n'); process.exit(1); }
  }
  stdout.write((await hashPassword(pw)) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { stderr.write(`hash-console-password: ${err instanceof Error ? err.message : String(err)}\n`); process.exit(1); });
}
