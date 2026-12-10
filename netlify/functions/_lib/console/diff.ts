import { INVISIBLE_RE } from './paths';

// Unified diff for the console's diff viewer (docs/04 section 3.3, docs/06 section 16).
//
// The output is DATA: structured lines and a plain-text unified diff. There is no HTML here; the UI renders every
// line with textContent (escaped), never innerHTML. Added lines carry risk flags that the viewer highlights:
// new localStorage use, new fetch( calls, Supabase "sb-" storage-key access and new external URLs (06 section 16).
//
// Algorithm: trim the common prefix and suffix, then Myers O(ND) on the middle. Above MAX_EDIT_DISTANCE the middle
// is shown as one replace block (correct, just less minimal), so a 200 KB rewrite cannot burn function time.

export type DiffLineType = 'context' | 'add' | 'del';
export type RiskFlag = 'localStorage' | 'fetch' | 'supabase_key' | 'external_url' | 'inline_script' | 'service_worker'
  | 'dynamic_import' | 'navigation' | 'invisible_chars';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  /** 1-based line number in the old file (context and del). */
  old?: number;
  /** 1-based line number in the new file (context and add). */
  new?: number;
  /** Only on added lines. */
  flags?: RiskFlag[];
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  action: 'create' | 'update' | 'delete';
  hunks: DiffHunk[];
  added: number;
  removed: number;
  /** All risk flags found on added lines (sorted, unique). */
  flags: RiskFlag[];
  /** True when the old or new file has no final newline (shown as "\ No newline at end of file" in the text). */
  noFinalNewline: { old: boolean; new: boolean };
  /** True when the diff was cut to MAX_DIFF_LINES for display. */
  truncated: boolean;
}

export const CONTEXT_LINES = 3;
export const MAX_EDIT_DISTANCE = 4000;
export const MAX_DIFF_LINES = 6000;

/** Splits text into lines without the line endings. "" has no lines; a trailing "\n" does not add an empty line. */
export function splitLines(text: string): { lines: string[]; finalNewline: boolean } {
  if (text === '') return { lines: [], finalNewline: true };
  const normalized = text.replace(/\r\n/g, '\n');
  const finalNewline = normalized.endsWith('\n');
  const lines = (finalNewline ? normalized.slice(0, -1) : normalized).split('\n');
  return { lines, finalNewline };
}

type Op = { type: DiffLineType; a: number; b: number }; // a/b: 0-based indexes in old/new

/** Myers shortest edit script between a and b. Returns null when the distance exceeds `max`. */
function myers(a: readonly string[], b: readonly string[], max: number): Op[] | null {
  const n = a.length, m = b.length;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, v, d, n, m, offset, a, b);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], last: Int32Array, dEnd: number, n: number, m: number, offset: number,
  _a: readonly string[], _b: readonly string[]): Op[] {
  const ops: Op[] = [];
  let x = n, y = m;
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { ops.push({ type: 'context', a: --x, b: --y }); }
    if (x === prevX) ops.push({ type: 'add', a: x, b: --y });
    else ops.push({ type: 'del', a: --x, b: y });
  }
  while (x > 0 && y > 0) ops.push({ type: 'context', a: --x, b: --y });
  void last;
  return ops.reverse();
}

function editScript(a: readonly string[], b: readonly string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ type: 'context', a: i, b: i });
  const mid = myers(midA, midB, Math.min(MAX_EDIT_DISTANCE, midA.length + midB.length))
    ?? [...midA.map((_, i) => ({ type: 'del' as const, a: i, b: 0 })), ...midB.map((_, i) => ({ type: 'add' as const, a: midA.length, b: i }))];
  for (const op of mid) ops.push({ type: op.type, a: op.a + pre, b: op.b + pre });
  for (let i = 0; i < suf; i++) ops.push({ type: 'context', a: a.length - suf + i, b: b.length - suf + i });
  return ops;
}

// ---------------------------------------------------------------- risk flags (06 section 16)

const RISK_RULES: Array<[RiskFlag, RegExp]> = [
  ['localStorage', /\b(localStorage|sessionStorage|indexedDB)\b/],
  ['fetch', /\bfetch\s*\(|\bXMLHttpRequest\b|\bsendBeacon\s*\(|\bnew\s+WebSocket\s*\(|\bEventSource\s*\(/],
  ['supabase_key', /['"`]sb-|\bsb-[a-z0-9]+-auth-token\b|\bsb_(publishable|secret)_/i],
  ['external_url', /\b(?:https?|wss?):\/\/(?!localhost\b|127\.0\.0\.1\b)[^\s'"`)<>]+|(?:^|[\s'"`(=])\/\/[a-z0-9.-]+\.[a-z]{2,}/i],
  ['inline_script', /<script\b|\bon[a-z]+\s*=\s*["']|javascript:|\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b|\bDOMParser\b|\beval\s*\(|\bnew\s+Function\s*\(/i],
  ['service_worker', /\bserviceWorker\b|\bimportScripts\s*\(/],
  ['dynamic_import', /\bimport\s*\(/],
  ['navigation', /\blocation(?:\.href)?\s*=(?!=)|\blocation\.(?:assign|replace)\s*\(|\bwindow\.open\s*\(/],
  ['invisible_chars', INVISIBLE_RE],
];

/** Invisible and bidi characters made visible as [U+XXXX] (row X5). Applied to every displayed line. */
export function showInvisible(text: string): string {
  return text.replace(new RegExp(INVISIBLE_RE.source, 'g'), (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
}

export function riskFlags(line: string): RiskFlag[] {
  return RISK_RULES.filter(([, re]) => re.test(line)).map(([f]) => f);
}

// ---------------------------------------------------------------- public API

/** Diff two texts as structured hunks. `oldText` is "" for a create, `newText` is "" for a delete. */
export function diffFile(path: string, action: FileDiff['action'], oldText: string, newText: string,
  context = CONTEXT_LINES): FileDiff {
  const oldS = splitLines(oldText);
  const newS = splitLines(newText);
  const ops = editScript(oldS.lines, newS.lines);

  const hunks: DiffHunk[] = [];
  const changeIdx = ops.map((o, i) => (o.type === 'context' ? -1 : i)).filter((i) => i >= 0);
  let i = 0;
  while (i < changeIdx.length) {
    let start = Math.max(0, changeIdx[i]! - context);
    let end = Math.min(ops.length - 1, changeIdx[i]! + context);
    while (i + 1 < changeIdx.length && changeIdx[i + 1]! - context <= end + 1) {
      i++;
      end = Math.min(ops.length - 1, changeIdx[i]! + context);
    }
    const slice = ops.slice(start, end + 1);
    const lines: DiffLine[] = slice.map((o) => {
      if (o.type === 'context') return { type: 'context', text: showInvisible(oldS.lines[o.a]!), old: o.a + 1, new: o.b + 1 };
      if (o.type === 'del') return { type: 'del', text: showInvisible(oldS.lines[o.a]!), old: o.a + 1 };
      const raw = newS.lines[o.b]!;
      const flags = riskFlags(raw);
      const text = showInvisible(raw);
      return flags.length ? { type: 'add', text, new: o.b + 1, flags } : { type: 'add', text, new: o.b + 1 };
    });
    const first = slice[0]!;
    const oldLines = slice.filter((o) => o.type !== 'add').length;
    const newLines = slice.filter((o) => o.type !== 'del').length;
    hunks.push({
      oldStart: oldLines === 0 ? first.a : first.a + 1,
      oldLines,
      newStart: newLines === 0 ? first.b : first.b + 1,
      newLines,
      lines,
    });
    i++;
    start = end + 1;
  }

  let shown = 0;
  let truncated = false;
  const kept: DiffHunk[] = [];
  for (const h of hunks) {
    if (shown + h.lines.length > MAX_DIFF_LINES) { truncated = true; break; }
    shown += h.lines.length;
    kept.push(h);
  }
  const all = hunks.flatMap((h) => h.lines);
  const flags = [...new Set(all.flatMap((l) => l.flags ?? []))].sort();
  return {
    path,
    action,
    hunks: kept,
    added: all.filter((l) => l.type === 'add').length,
    removed: all.filter((l) => l.type === 'del').length,
    flags,
    noFinalNewline: { old: oldText !== '' && !oldS.finalNewline, new: newText !== '' && !newS.finalNewline },
    truncated,
  };
}

/** The same diff as plain unified-diff text (docs/03: "diff is text; the UI escapes it"). */
export function formatUnified(d: FileDiff): string {
  const from = d.action === 'create' ? '/dev/null' : `a/${d.path}`;
  const to = d.action === 'delete' ? '/dev/null' : `b/${d.path}`;
  const out = [`--- ${from}`, `+++ ${to}`];
  for (const h of d.hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    for (const l of h.lines) out.push((l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ') + l.text);
  }
  if (d.truncated) out.push('[diff truncated]');
  return out.join('\n') + '\n';
}
