import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

function flatten(obj: unknown, prefix = '', out: Record<string, string> = {}) {
  if (typeof obj === 'string') out[prefix] = obj;
  else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

// "_meta" is bookkeeping (es_status), not copy.
const load = (l: 'en' | 'es') => {
  const { _meta, ...rest } = JSON.parse(read(`src/i18n/${l}.json`));
  return { meta: _meta, flat: flatten(rest) };
};

function walk(dir: string, exts: string[], out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'dist', '.git'].includes(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.includes(path.extname(name))) out.push(full);
  }
  return out;
}

const en = load('en');
const es = load('es');

describe('catalogs', () => {
  it('en.json and es.json have identical key sets', () => {
    const e = Object.keys(en.flat).sort();
    const s = Object.keys(es.flat).sort();
    expect(e.filter((k) => !(k in es.flat)), 'missing in es').toEqual([]);
    expect(s.filter((k) => !(k in en.flat)), 'missing in en').toEqual([]);
  });

  it('no empty values', () => {
    for (const [l, c] of [['en', en], ['es', es]] as const) {
      expect(Object.entries(c.flat).filter(([, v]) => v.trim() === '').map(([k]) => `${l}:${k}`)).toEqual([]);
    }
  });

  it('placeholders match between EN and ES', () => {
    const ph = (s: string) => (s.match(/\{[a-zA-Z]+\}/g) ?? []).sort().join(',');
    const bad = Object.keys(en.flat).filter((k) => k in es.flat && ph(en.flat[k]) !== ph(es.flat[k]));
    expect(bad).toEqual([]);
  });

  it('es.json keeps the pending-maria marker (D10.7)', () => {
    expect(es.meta?.es_status).toBe('pending-maria');
  });

  it('support address is never translated', () => {
    for (const [k, v] of Object.entries(en.flat)) {
      if (v.includes('support@')) expect(v).toContain('support@cleanconnect.com');
      if (v.includes('support@') && es.flat[k]) expect(es.flat[k]).toContain('support@cleanconnect.com');
    }
  });
});

describe('keys used in the code exist', () => {
  const htmlFiles = [
    ...['index.html', '404.html'].map((f) => path.join(root, f)).filter(existsSync),
    ...walk(path.join(root, 'auth'), ['.html']),
    ...walk(path.join(root, 'account'), ['.html']),
  ];
  // src/console has its own EN/ES catalog under src/console/strings (PP4); it is checked in the block below.
  const consoleDir = `${path.sep}src${path.sep}console${path.sep}`;
  const srcFiles = walk(path.join(root, 'src'), ['.ts', '.js'])
    .filter((f) => !f.includes(`${path.sep}i18n${path.sep}`) && !f.includes(consoleDir));

  const used = new Map<string, string>(); // key -> first file
  const add = (k: string, f: string) => { if (!used.has(k)) used.set(k, path.relative(root, f)); };

  for (const f of htmlFiles) {
    const html = readFileSync(f, 'utf8');
    for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) add(m[1], f);
    for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
      for (const pair of m[1].split(';')) {
        const key = pair.split(':')[1]?.trim();
        if (key) add(key, f);
      }
    }
  }
  for (const f of srcFiles) {
    const code = readFileSync(f, 'utf8');
    for (const m of code.matchAll(/\bt\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g)) add(m[1], f);
    for (const m of code.matchAll(/(?:messageKey|titleKey|bodyKey|labelKey)\s*[:=]\s*['"`]([a-z][A-Za-z0-9_.-]*\.[A-Za-z0-9_.-]+)['"`]/g)) add(m[1], f);
  }

  it('finds pages and sources to check', () => {
    expect(htmlFiles.length + srcFiles.length).toBeGreaterThan(0);
  });

  it('every used key exists in en.json and es.json', () => {
    const missing = [...used].filter(([k]) => !(k in en.flat) || !(k in es.flat)).map(([k, f]) => `${k} (${f})`);
    expect(missing).toEqual([]);
  });
});

describe('Agent Console catalog (src/console/strings, PP4)', () => {
  const dir = path.join(root, 'src/console');
  const loadConsole = (l: 'en' | 'es') => {
    const { _meta, ...rest } = JSON.parse(read(`src/console/strings/${l}.json`));
    return flatten(rest);
  };
  const cen = existsSync(path.join(dir, 'strings/en.json')) ? loadConsole('en') : {};
  const ces = existsSync(path.join(dir, 'strings/es.json')) ? loadConsole('es') : {};
  const used = new Map<string, string>();
  for (const f of walk(dir, ['.ts'])) {
    for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g)) if (!used.has(m[1])) used.set(m[1], path.relative(root, f));
  }
  const html = path.join(root, 'console/index.html');
  if (existsSync(html)) for (const m of readFileSync(html, 'utf8').matchAll(/data-i18n(?:-attr)?="(?:[a-z-]+:)?([^"]+)"/g)) used.set(m[1], 'console/index.html');

  it('every key the console uses is in its own en.json and es.json', () => {
    const missing = [...used].filter(([k]) => !(k in cen) || !(k in ces)).map(([k, f]) => `${k} (${f})`);
    expect(missing).toEqual([]);
  });
  it('the console catalogs have the same keys and placeholders', () => {
    expect(Object.keys(cen).sort()).toEqual(Object.keys(ces).sort());
    const ph = (x: string) => (x.match(/\{[a-zA-Z]+\}/g) ?? []).sort().join(',');
    expect(Object.keys(cen).filter((k) => ph(cen[k]) !== ph(ces[k] ?? ''))).toEqual([]);
  });
});
