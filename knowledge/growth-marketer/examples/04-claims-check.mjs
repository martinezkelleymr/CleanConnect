#!/usr/bin/env node
// Lints go-to-market drafts (the worked examples in this folder, or any file you pass) against Sol's honesty rules.
// No network, no secrets. Usage: node 04-claims-check.mjs [file.md ...]   (default: every 0*.md next to this script)
//
// Rules (each finding is { file, line, rule, text }):
//   N1  A line with a money amount, a percentage, a large number or a multiple needs a label: [S#] sourced, [A] assumption,
//       [F] real CleanConnect figure, or a placeholder ({{name}} or <fill>). Lines in fenced code blocks are skipped.
//   B1  No banned absolute or invented claims (income guarantees, "#1", "risk-free", "as seen on", ...). A line marked
//       [avoid] is a "do not say" example and is skipped.
//   T1  A file that talks about SMS or text messages must include the opt-out word STOP.
//   L1  EN and ES sections (headings that start with EN or ES) must come in equal numbers.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NUMBER = /\$\s?\d|\d\s?%|\b\d{1,3}(?:,\d{3})+\b|\b\d+(?:\.\d+)?\s?x\b|\b\d+\s?k\b/i;
const LABEL = /\[(?:S\d+|A|F)\]|\{\{[a-z_]+\}\}|<fill[^>]*>/i;
export const BANNED = [
  /guaranteed\s+(?:income|earnings|jobs|hours)/i,
  /ingresos?\s+garantizados?|ganancias?\s+garantizadas?/i,
  /\b(?:best|top)\s+(?:cleaners?|cleaning\s+service)\s+in\b/i,
  /\bel\s+mejor\s+servicio\b/i,
  /(?:^|\s)#1(?:\s|$)/,
  /risk[- ]free|sin\s+riesgo/i,
  /100\s?%\s+(?:safe|insured|guaranteed)/i,
  /as\s+seen\s+(?:on|in)\b/i,
  /\byou(?:'ll| will)\s+(?:earn|make)\s+\$/i,
];

export function checkText(file, text) {
  const findings = [];
  const add = (line, rule, t) => findings.push({ file, line, rule, text: t.trim().slice(0, 100) });
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let en = 0;
  let es = 0;
  lines.forEach((raw, i) => {
    if (/^\s*```/.test(raw)) { inFence = !inFence; return; }
    if (inFence) return;
    const heading = /^#{2,4}\s+(EN|ES)\b/.exec(raw);
    if (heading) { if (heading[1] === 'EN') en++; else es++; }
    if (/\[avoid\]/i.test(raw)) return;
    if (NUMBER.test(raw) && !LABEL.test(raw)) add(i + 1, 'N1 unlabeled number', raw);
    for (const re of BANNED) if (re.test(raw)) add(i + 1, 'B1 banned claim', raw);
  });
  if (/\bSMS\b|text messages?|mensajes? de texto/i.test(text) && !/\bSTOP\b/.test(text)) add(1, 'T1 text without STOP opt-out', 'file mentions SMS or texts');
  if (en !== es) add(1, 'L1 EN/ES sections differ', `EN sections: ${en}, ES sections: ${es}`);
  return findings;
}

function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = argv.length ? argv : readdirSync(here).filter((f) => /^0\d-.*\.md$/.test(f)).sort().map((f) => join(here, f));
  let bad = 0;
  for (const f of files) {
    const findings = checkText(f, readFileSync(f, 'utf8'));
    for (const x of findings) { bad++; console.error(`${x.file}:${x.line} ${x.rule}: ${x.text}`); }
  }
  if (bad) { console.error(`FAIL: ${bad} finding(s)`); process.exit(1); }
  console.log(`PASS: ${files.length} file(s) follow the honesty rules (labeled numbers, no banned claims, STOP present, EN/ES balanced)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
