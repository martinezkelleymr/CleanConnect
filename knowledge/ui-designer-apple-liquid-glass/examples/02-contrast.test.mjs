import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ratio, over, hex } from './02-contrast.mjs';
test('formula matches known values', () => {
  assert.equal(ratio(hex('#000000'), hex('#ffffff')).toFixed(1), '21.0');
  assert.equal(ratio(hex('#777777'), hex('#ffffff')).toFixed(2), '4.48');   // the classic "just fails AA" grey
});
test('light glass bar keeps AA text over the worst backdrops', () => {
  for (const backdrop of ['#000000', '#0060df', '#ff3b30', '#ffffff']) {
    const surface = over([255, 255, 255], 0.72, hex(backdrop));
    assert.ok(ratio(hex('#1c1c1e'), surface) >= 4.5, `label over ${backdrop}`);
  }
});
test('accent link meets 4.5:1 on the opaque light surface', () => assert.ok(ratio(hex('#0060df'), hex('#ffffff')) >= 4.5));
test('a 40% tint would fail over black: why the token is 0.72', () => {
  assert.ok(ratio(hex('#1c1c1e'), over([255, 255, 255], 0.4, hex('#000000'))) < 4.5);
});
