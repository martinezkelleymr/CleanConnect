// @vitest-environment node
// Argus finding #8: every top-level file in netlify/functions/ must be in the docs/03 section 4 inventory
// (tests/unit/function-inventory.ts) and must run the guard, unless it is a listed, reasoned exception.
//
// KNOWN FAILURES UNTIL DELETION: netlify/functions/zz-probe.mts and zz-flat.mts are NOT in the inventory
// and do not call the guard, so their tests fail on purpose. They are pending the lead's approval to delete.
// Do not allow-list them and do not weaken these tests: delete the two files.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FUNCTION_FILE_EXTENSIONS, FUNCTION_INVENTORY, type InventoryEntry } from './function-inventory';

const FN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../netlify/functions');

const topLevelFunctionFiles = (): string[] =>
  readdirSync(FN_DIR)
    .filter((name) => !name.startsWith('_'))
    .filter((name) => statSync(join(FN_DIR, name)).isFile())
    .filter((name) => FUNCTION_FILE_EXTENSIONS.some((ext) => name.endsWith(ext)))
    .sort();

// Remove comments so a mention in a comment cannot satisfy a check.
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

const GUARD_IMPORT = /from\s+['"](?:\.\/_lib|\.\.)\/guard(?:\.[mc]?[jt]s)?['"]/;
const GUARD_CALL = /\b(?:guard|requireUser)\s*\(/;
const CONSOLE_IMPORT = /from\s+['"]\.\/_lib\/console\/([\w-]+)(?:\.[mc]?[jt]s)?['"]/g;

const readSource = (path: string): string => stripComments(readFileSync(path, 'utf8'));

/** Does this module import the guard and call guard( or requireUser( ? */
const usesGuardDirectly = (src: string): boolean => GUARD_IMPORT.test(src) && GUARD_CALL.test(src);

/** Console wrapper files (under _lib/console) imported by this source that themselves use the guard. */
const guardedConsoleWrappers = (src: string): string[] =>
  [...src.matchAll(CONSOLE_IMPORT)]
    .map((m) => m[1] as string)
    .filter((name) => {
      const p = ['.ts', '.mts', '.js', '.mjs'].map((e) => join(FN_DIR, '_lib/console', name + e)).find(existsSync);
      return p ? usesGuardDirectly(readSource(p)) : false;
    });

const files = topLevelFunctionFiles();
const byFile = new Map<string, InventoryEntry>(FUNCTION_INVENTORY.map((e) => [e.file, e]));

describe('function inventory allow-list', () => {
  it('has no duplicate file names and every exception states a reason', () => {
    expect(new Set(FUNCTION_INVENTORY.map((e) => e.file)).size).toBe(FUNCTION_INVENTORY.length);
    for (const e of FUNCTION_INVENTORY) {
      if (e.kind === 'exception') expect(e.reason.trim().length, e.file).toBeGreaterThan(10);
    }
  });

  it('lists only files with a supported extension and no underscore prefix', () => {
    for (const e of FUNCTION_INVENTORY) {
      expect(e.file.startsWith('_'), e.file).toBe(false);
      expect(FUNCTION_FILE_EXTENSIONS.some((x) => e.file.endsWith(x)), e.file).toBe(true);
    }
  });

  it('finds the function files on disk (sanity: the scan is not empty)', () => {
    expect(files.length).toBeGreaterThan(0);
  });
});

describe('every top-level function file is in the docs/03 section 4 inventory', () => {
  it.each(files)('%s is allow-listed', (file) => {
    expect(byFile.has(file), `${file} is not in tests/unit/function-inventory.ts (docs/03 section 4)`).toBe(true);
  });
});

describe('every top-level function file runs the guard, or is a listed exception', () => {
  it.each(files)('%s', (file) => {
    const entry = byFile.get(file);
    if (entry?.kind === 'exception') {
      expect(entry.reason.length).toBeGreaterThan(10);
      return;
    }
    const src = readSource(join(FN_DIR, file));
    const direct = usesGuardDirectly(src);
    const viaWrapper = guardedConsoleWrappers(src).length > 0 && GUARD_CALL.test(src.replace(/\bguard\b/g, 'guard')) ? true : guardedConsoleWrappers(src).length > 0;
    // A console file may call the guard through a _lib/console wrapper that itself imports ../guard.
    const allowedWrapper = entry?.console === true && viaWrapper;
    expect(
      direct || allowedWrapper,
      `${file} must import ./_lib/guard and call guard(/requireUser( (or, for console functions, use a _lib/console wrapper that does), or be a listed exception with a reason`,
    ).toBe(true);
  });
});
