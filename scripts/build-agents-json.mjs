#!/usr/bin/env node
// Builds netlify/functions/_generated/agents.json for the Agent Console (docs/04-agent-console.md section 2).
//
// Reads .claude/agents/*.md (frontmatter: name, description, model, personality, skills; the body is the system
// prompt), the preloaded skills' SKILL.md bodies, and the files in knowledge/<name>/{docs,examples}. The output is
// bundled into the console functions ONLY. It is never a public static file: the `agents` action serves just the
// summary (name, description, model, personality) to a verified super_admin. The file is generated, git-ignored and
// deterministic (no timestamps), so the prompt bytes stay stable for prompt caching.
//
// Usage: node scripts/build-agents-json.mjs [--root <repo>] [--out <file>] [--strict]
// Fails (exit 1) on a malformed agent file, a missing skill or a symlink. An agent with an unknown model is skipped
// with a warning (docs/06 row A5); --strict makes that fail too.
// Reads no environment variable and no secret.

import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Keep in sync with netlify/functions/_lib/console/models.ts MODEL_ALIASES / ALLOWED_MODEL_IDS (a unit test checks).
export const MODEL_ALIASES = {
  opus: 'claude-opus-5-5',
  inherit: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
};
export const ALLOWED_MODEL_IDS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];

export const LIMITS = {
  maxAgentFileBytes: 200_000,
  maxKnowledgeDocBytes: 60_000, // one docs file; larger files are listed but not embedded
  maxKnowledgeDocsPerAgent: 200_000, // all embedded docs text for one agent
};

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ---------------------------------------------------------------- frontmatter (a small, strict YAML subset)

function unquote(raw, where) {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) throw new Error(`${where}: unterminated double-quoted string`);
    try { return JSON.parse(v); } catch { throw new Error(`${where}: unsupported escape in double-quoted string`); }
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) throw new Error(`${where}: unterminated single-quoted string`);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v.replace(/\s+#.*$/, '');
}

/**
 * Splits a Markdown file into { data, body }. The frontmatter must start on the first line. Supported: `key: scalar`
 * (plain, "double" or 'single' quoted), `key: [a, b]` and `key:` followed by `  - item` lines. Keys with other shapes
 * (nested maps, block scalars) are kept as null and their indented lines skipped; the console reads none of them.
 */
export function parseFrontmatter(text, where = 'file') {
  const src = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!src.startsWith('---\n')) throw new Error(`${where}: frontmatter must start on the first line`);
  const end = src.indexOf('\n---', 4);
  if (end < 0) throw new Error(`${where}: frontmatter is not closed`);
  const afterClose = src.indexOf('\n', end + 4);
  const lines = src.slice(4, end).split('\n');
  const body = afterClose < 0 ? '' : src.slice(afterClose + 1);
  const data = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!m) throw new Error(`${where}: cannot parse frontmatter line ${i + 2}`);
    const [, key, rest = ''] = m;
    if (Object.hasOwn(data, key)) throw new Error(`${where}: duplicate key ${key}`);
    if (rest.trim() === '') {
      const items = [];
      let nested = false;
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i++;
        const t = lines[i].trim();
        if (t === '') continue;
        if (t.startsWith('- ')) items.push(unquote(t.slice(2), `${where}:${key}`));
        else nested = true;
      }
      data[key] = nested ? null : items;
    } else if (rest.trim().startsWith('[')) {
      const inner = rest.trim();
      if (!inner.endsWith(']')) throw new Error(`${where}: unterminated list for ${key}`);
      data[key] = inner.slice(1, -1).split(',').map((s) => unquote(s, `${where}:${key}`)).filter((s) => s !== '');
    } else if (/^[|>]/.test(rest.trim())) {
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) i++;
      data[key] = null;
    } else {
      data[key] = unquote(rest, `${where}:${key}`);
    }
  }
  return { data, body };
}

export function resolveModel(model, where) {
  if (model === undefined || model === null || model === '') return MODEL_ALIASES.opus;
  if (typeof model !== 'string') throw new Error(`${where}: model must be a string`);
  if (Object.hasOwn(MODEL_ALIASES, model)) return MODEL_ALIASES[model];
  if (ALLOWED_MODEL_IDS.includes(model)) return model;
  throw new Error(`${where}: unknown or not allow-listed model "${model}"`);
}

// ---------------------------------------------------------------- knowledge files

// docs/06 section 19, rows A1 and T16: an explicit allow-list. Only files directly in knowledge/<agent>/docs (Markdown)
// and knowledge/<agent>/examples (these text types). No recursion, so knowledge/node_modules, test output, fixtures
// and dotfiles are never read. Anything else is ignored, never embedded.
export const KNOWLEDGE_TYPES = {
  docs: ['.md'],
  examples: ['.md', '.mjs', '.ts', '.sql', '.json', '.txt'],
};

function listKnowledgeDir(dir, root, kind) {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
    if (!KNOWLEDGE_TYPES[kind].includes(ext)) continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`${relative(root, full)}: symlinks are not allowed in knowledge/`);
    if (!st.isFile()) continue;
    out.push({ full, path: relative(root, full).split(sep).join('/'), size: st.size });
  }
  return out;
}

function knowledgeFor(root, agentName) {
  const base = join(root, 'knowledge', agentName);
  const files = [];
  const docs = [];
  let embedded = 0;
  for (const kind of ['docs', 'examples']) {
    for (const f of listKnowledgeDir(join(base, kind), root, kind)) {
      files.push({ path: f.path, kind, size: f.size });
      if (kind !== 'docs') continue; // examples are listed (name, size), never embedded
      if (f.size > LIMITS.maxKnowledgeDocBytes || embedded + f.size > LIMITS.maxKnowledgeDocsPerAgent) continue;
      const text = readFileSync(f.full, 'utf8');
      if (text.includes('\0')) continue;
      embedded += f.size;
      docs.push({ path: f.path, text });
    }
  }
  return { files, docs };
}

// ---------------------------------------------------------------- bundle

export function buildAgentsBundle(root, { strict = false, warn = (m) => console.warn(m) } = {}) {
  const agentsDir = join(root, '.claude', 'agents');
  const names = readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort();
  if (names.length === 0) throw new Error('.claude/agents has no agent files');
  const skills = {};
  const agents = [];
  for (const file of names) {
    const where = `.claude/agents/${file}`;
    const full = join(agentsDir, file);
    if (lstatSync(full).isSymbolicLink()) throw new Error(`${where}: symlinks are not allowed`);
    const text = readFileSync(full, 'utf8');
    if (Buffer.byteLength(text) > LIMITS.maxAgentFileBytes) throw new Error(`${where}: file too large`);
    const { data, body } = parseFrontmatter(text, where);
    const name = data.name;
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error(`${where}: name must be lowercase-hyphen`);
    if (`${name}.md` !== file) throw new Error(`${where}: name "${name}" must match the file name`);
    if (typeof data.description !== 'string' || data.description.trim() === '') throw new Error(`${where}: description is required`);
    if (data.personality !== undefined && typeof data.personality !== 'string') throw new Error(`${where}: personality must be a string`);
    const skillNames = data.skills === undefined ? [] : data.skills;
    if (!Array.isArray(skillNames) || skillNames.some((s) => typeof s !== 'string' || !NAME_RE.test(s))) {
      throw new Error(`${where}: skills must be a list of skill names`);
    }
    for (const s of skillNames) {
      if (Object.hasOwn(skills, s)) continue;
      const skillFile = join(root, '.claude', 'skills', s, 'SKILL.md');
      if (!existsSync(skillFile)) throw new Error(`${where}: skill "${s}" not found`);
      if (lstatSync(skillFile).isSymbolicLink()) throw new Error(`.claude/skills/${s}/SKILL.md: symlinks are not allowed`);
      skills[s] = parseFrontmatter(readFileSync(skillFile, 'utf8'), `.claude/skills/${s}/SKILL.md`).body.trim();
    }
    let modelId;
    try {
      modelId = resolveModel(data.model, where);
    } catch (err) {
      // docs/06 row A5: an agent with an unknown model is skipped (not served), unless --strict.
      if (strict) throw err;
      warn(`build-agents-json: skipped ${where}: ${err.message}`);
      continue;
    }
    const prompt = body.trim();
    if (prompt === '') throw new Error(`${where}: the body (system prompt) is empty`);
    agents.push({
      name,
      description: data.description.trim(),
      model: typeof data.model === 'string' ? data.model : 'inherit',
      model_id: modelId,
      personality: typeof data.personality === 'string' ? data.personality.trim() : '',
      skills: skillNames,
      prompt,
      knowledge: knowledgeFor(root, name),
    });
  }
  const sortedSkills = Object.fromEntries(Object.entries(skills).sort(([a], [b]) => (a < b ? -1 : 1)));
  const payload = { agents, skills: sortedSkills };
  const content_hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { version: 1, content_hash, ...payload };
}

function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const arg = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const root = resolve(arg('--root') ?? join(here, '..'));
  const out = resolve(arg('--out') ?? join(root, 'netlify', 'functions', '_generated', 'agents.json'));
  const bundle = buildAgentsBundle(root, { strict: argv.includes('--strict') });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(bundle, null, 2) + '\n');
  const kb = Math.round(Buffer.byteLength(JSON.stringify(bundle)) / 1024);
  console.log(`build-agents-json: ${bundle.agents.length} agents, ${Object.keys(bundle.skills).length} skills, ${kb} KB → ${relative(root, out)}`);
  // docs/06 row A6: show what each agent's system prompt costs (about 4 characters per token; skills + knowledge docs).
  for (const a of bundle.agents) {
    const chars = a.prompt.length + a.skills.reduce((n, s) => n + (bundle.skills[s]?.length ?? 0), 0)
      + a.knowledge.docs.reduce((n, d) => n + d.text.length, 0);
    console.log(`  ${a.name.padEnd(32)} ${a.model_id.padEnd(18)} ~${Math.round(chars / 4)} tokens max`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`build-agents-json: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
