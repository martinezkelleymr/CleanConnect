import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkManifest } from './01-check-manifest.mjs';
const good = JSON.parse(readFileSync(new URL('./site/manifest.webmanifest', import.meta.url)));
test('the CleanConnect manifest passes', () => assert.deepEqual(checkManifest(good), []));
test('missing 512 icon and bad display fail', () => {
  const bad = { ...good, display: 'browser', icons: good.icons.slice(0, 1) };
  const e = checkManifest(bad);
  assert.ok(e.some((x) => x.includes('display')));
  assert.ok(e.some((x) => x.includes('512x512')));
});
