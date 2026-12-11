import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText } from './04-claims-check.mjs';

const rules = (text) => checkText('t.md', text).map((f) => f.rule.split(' ')[0]);

test('labeled numbers and placeholders pass', () => {
  assert.deepEqual(rules('The booking fee is 7% [A].\nThe fee is {{booking_fee_pct}}.\nWe raise $750,000 [A].\nWaitlist: <fill: real count>.'), []);
});

test('an unlabeled amount, percentage or multiple fails (N1)', () => {
  assert.deepEqual(rules('We keep 20% of every job.'), ['N1']);
  assert.deepEqual(rules('A clean costs $175.'), ['N1']);
  assert.deepEqual(rules('Our LTV:CAC is 14x.'), ['N1']);
});

test('numbers inside code fences are skipped', () => {
  assert.deepEqual(rules('```\nprice = $175 and 20%\n```'), []);
});

test('banned claims fail, but a line marked [avoid] is allowed (B1)', () => {
  assert.deepEqual(rules('Guaranteed income for every cleaner.'), ['B1']);
  assert.deepEqual(rules('Somos el mejor servicio de Miami.'), ['B1']);
  assert.deepEqual(rules('It is risk-free.'), ['B1']);
  assert.deepEqual(rules('- Do not say "guaranteed income" [avoid]'), []);
});

test('texts need a STOP opt-out (T1)', () => {
  assert.deepEqual(rules('Here is the SMS script: Hi, this is CleanConnect.'), ['T1']);
  assert.deepEqual(rules('SMS script: Hi, this is CleanConnect. Reply STOP to opt out.'), []);
});

test('EN and ES sections must be balanced (L1)', () => {
  assert.deepEqual(rules('### EN\nHello\n'), ['L1']);
  assert.deepEqual(rules('### EN\nHello\n### ES\nHola\n'), []);
});
