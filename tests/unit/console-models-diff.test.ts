// @vitest-environment node
// Model alias mapping and the spend price table (docs/04 sections 2 and 3.4); the diff for the console viewer
// (docs/06 rows X4, X5, X6).
import { describe, it, expect } from 'vitest';
import {
  ALLOWED_MODEL_IDS, MODEL_ALIASES, NANO_PER_CENT, PRICES, estimateNanoCents, nanoToCents, resolveModelId, totalTokens,
} from '../../netlify/functions/_lib/console/models';
import { diffFile, formatUnified, riskFlags, splitLines } from '../../netlify/functions/_lib/console/diff';
// @ts-expect-error plain .mjs module
import * as script from '../../scripts/build-agents-json.mjs';

describe('model aliases', () => {
  it('maps the documented aliases to exact IDs (docs/04 section 2)', () => {
    expect(resolveModelId(undefined)).toBe('claude-opus-5-5');
    expect(resolveModelId('')).toBe('claude-opus-5-5');
    expect(resolveModelId('inherit')).toBe('claude-opus-5-5');
    expect(resolveModelId('opus')).toBe('claude-opus-5-5');
    expect(resolveModelId('sonnet')).toBe('claude-sonnet-5-5');
    expect(resolveModelId('haiku')).toBe('claude-haiku-5-5');
    expect(resolveModelId('fable')).toBe('claude-fable-5-2');
    expect(resolveModelId('claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
  });
  it('refuses unknown aliases and IDs off the allow-list', () => {
    for (const m of ['gpt-4', 'claude-opus-4-1', 'Opus', 'claude-opus-5-5-20261201', 42]) expect(() => resolveModelId(m)).toThrow();
  });
  it('the build script uses the same map (kept in sync by this test)', () => {
    expect(script.MODEL_ALIASES).toEqual(MODEL_ALIASES);
    expect(script.ALLOWED_MODEL_IDS).toEqual([...ALLOWED_MODEL_IDS]);
  });
});

describe('spend estimate (integer nano-cents)', () => {
  it('prices are integers: Opus $4/$20 per MTok, cache read 0.1x, cache write 1.25x', () => {
    expect(PRICES['claude-opus-5-5']).toEqual({ input: 400_000, output: 2_000_000, cacheWrite: 500_000, cacheRead: 40_000 });
    for (const p of Object.values(PRICES)) for (const v of Object.values(p)) expect(Number.isSafeInteger(v)).toBe(true);
  });
  it('1M Opus output tokens is $20 = 2,000 cents', () => {
    const nano = estimateNanoCents({ output_tokens: 1_000_000 }, 'claude-opus-5-5');
    expect(nano / NANO_PER_CENT).toBe(2000);
  });
  it('counts every token type, ignores junk, rounds cents up', () => {
    const u = { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 2000, cache_read_input_tokens: 10_000 };
    expect(totalTokens(u)).toBe(13_500);
    expect(estimateNanoCents(u, 'claude-haiku-5-5')).toBe(1000 * 10_000 + 500 * 50_000 + 2000 * 12_500 + 10_000 * 1_000);
    expect(totalTokens({ input_tokens: -5, output_tokens: 1.5 as number })).toBe(0);
    expect(nanoToCents(1)).toBe(1);
    expect(nanoToCents(0)).toBe(0);
  });
  it('a fallback to a pricier model is priced at the pricier model, never cheaper', () => {
    const u = { output_tokens: 1000 };
    expect(estimateNanoCents(u, 'claude-sonnet-5-5', 'claude-opus-5-5')).toBe(estimateNanoCents(u, 'claude-opus-5-5'));
    expect(estimateNanoCents(u, 'claude-opus-5-5', 'claude-haiku-5-5')).toBe(estimateNanoCents(u, 'claude-opus-5-5'));
    expect(estimateNanoCents(u, 'claude-opus-5-5', 'unknown-model')).toBe(estimateNanoCents(u, 'claude-opus-5-5'));
  });
});

describe('diff', () => {
  it('splits lines and tracks the final newline', () => {
    expect(splitLines('')).toEqual({ lines: [], finalNewline: true });
    expect(splitLines('a\nb\n')).toEqual({ lines: ['a', 'b'], finalNewline: true });
    expect(splitLines('a\r\nb')).toEqual({ lines: ['a', 'b'], finalNewline: false });
  });

  it('produces minimal hunks with context and line numbers', () => {
    const oldT = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const newT = oldT.replace('line 5\n', 'line five\n').replace('line 18\n', '');
    const d = diffFile('src/a.ts', 'update', oldT, newT);
    expect(d.added).toBe(1);
    expect(d.removed).toBe(2);
    expect(d.hunks).toHaveLength(2);
    expect(d.hunks[0]).toMatchObject({ oldStart: 2, oldLines: 7, newStart: 2, newLines: 7 });
    expect(d.hunks[0]!.lines.find((l) => l.type === 'add')).toEqual({ type: 'add', text: 'line five', new: 5 });
    expect(d.hunks[0]!.lines.find((l) => l.type === 'del')).toEqual({ type: 'del', text: 'line 5', old: 5 });
    const text = formatUnified(d);
    expect(text).toContain('--- a/src/a.ts\n+++ b/src/a.ts\n@@ -2,7 +2,7 @@');
    expect(text).toContain('-line 18');
  });

  it('X6: a create shows the whole file; a delete shows every removed line', () => {
    const content = Array.from({ length: 300 }, (_, i) => `x${i}`).join('\n');
    const c = diffFile('src/new.ts', 'create', '', content);
    expect(c.added).toBe(300);
    expect(c.hunks.flatMap((h) => h.lines)).toHaveLength(300);
    expect(formatUnified(c).startsWith('--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,300 @@')).toBe(true);
    const del = diffFile('src/old.ts', 'delete', content, '');
    expect(del.removed).toBe(300);
    expect(formatUnified(del)).toContain('+++ /dev/null');
  });

  it('X6: a 200 KB proposal renders every line (no silent folding)', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `const v${i} = ${i}; // ${'p'.repeat(20)}`).join('\n');
    const d = diffFile('src/big.ts', 'create', '', big);
    expect(d.truncated).toBe(false);
    expect(d.hunks.flatMap((h) => h.lines).length).toBe(5000);
  });

  it('a full rewrite beyond the edit-distance cap is still a correct replace', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
    const d = diffFile('src/r.ts', 'update', a, b);
    expect(d.added).toBe(3000);
    expect(d.removed).toBe(3000);
  });

  it('X1: content is data. HTML stays verbatim text; nothing is built as markup', () => {
    const d = diffFile('src/x.ts', 'create', '', '<img src=x onerror=alert(1)>\n</pre><script>alert(1)</script>\n');
    const lines = d.hunks[0]!.lines.map((l) => l.text);
    expect(lines).toEqual(['<img src=x onerror=alert(1)>', '</pre><script>alert(1)</script>']);
    expect(d.flags).toContain('inline_script');
  });

  it('X4: flags risky additions only', () => {
    const cases: Array<[string, string]> = [
      ['localStorage.setItem("a", b)', 'localStorage'], ['sessionStorage.x', 'localStorage'],
      ['await fetch(url)', 'fetch'], ['new XMLHttpRequest()', 'fetch'], ['navigator.sendBeacon(u, d)', 'fetch'],
      ['const k = "sb-abc-auth-token"', 'supabase_key'], ['img.src = "https://evil.example/x"', 'external_url'],
      ['el.innerHTML = s', 'inline_script'], ['eval(code)', 'inline_script'], ['new Function("x")', 'inline_script'],
      ['a.href = "javascript:alert(1)"', 'inline_script'], ['<button onclick="x()">', 'inline_script'],
      ['navigator.serviceWorker.register("/x.js")', 'service_worker'], ['await import(u)', 'dynamic_import'],
      ['location = next', 'navigation'], ['window.open(u)', 'navigation'], ['location.href = u', 'navigation'],
    ];
    for (const [line, flag] of cases) expect(riskFlags(line), line).toContain(flag);
    expect(riskFlags('const total = price + fee;')).toEqual([]);
    expect(riskFlags('fetch("http://localhost:8888/x")')).toEqual(['fetch']);
    const d = diffFile('src/a.ts', 'update', 'fetch(a)\n', 'fetch(a)\nconst x = 1;\n');
    expect(d.flags).toEqual([]); // the unchanged fetch line is context, not an addition
  });

  it('X5: invisible and bidi characters are flagged and shown as visible markers', () => {
    const d = diffFile('src/a.ts', 'create', '', 'const ok = true; // ‮ evil\nconst a​ = 1;\n');
    expect(d.flags).toContain('invisible_chars');
    const texts = d.hunks[0]!.lines.map((l) => l.text);
    expect(texts[0]).toContain('[U+202E]');
    expect(texts[1]).toContain('[U+200B]');
    expect(texts.join('')).not.toMatch(/[​‮]/);
  });
});
