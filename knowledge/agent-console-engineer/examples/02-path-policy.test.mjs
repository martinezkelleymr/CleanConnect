import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPath, checkProposal } from './02-path-policy.mjs';
test('allows app code', () => {
  for (const p of ['src/pages/book.js', 'supabase/migrations/20261208_reviews.sql', 'docs/notes.md'])
    assert.equal(checkPath(p), null, p);
});
test('blocks traversal, protected and unknown paths', () => {
  const cases = { '../etc/passwd': 'path traversal', 'src/../.claude/agents/x.md': 'path traversal',
    '/src/a.js': 'absolute or malformed path', '.claude/agents/orchestrator.md': 'path is protected',
    '.github/workflows/ci.yml': 'path is protected', 'netlify.toml': 'path is protected', 'src/.env.local': 'path is protected',
    'netlify/functions/console-approve.mts': 'path is protected', 'scripts/deploy.sh': 'path is outside the allow-list' };
  for (const [p, want] of Object.entries(cases)) assert.equal(checkPath(p), want, p);
});
test('limits proposals', () => {
  assert.deepEqual(checkProposal({ files: [{ path: 'src/a.js', content: 'x' }] }), []);
  assert.equal(checkProposal({ files: [] }).length, 1);
  assert.ok(checkProposal({ files: [{ path: 'src/a.js', content: 'x'.repeat(200_001) }] })[0].includes('too large'));
});
