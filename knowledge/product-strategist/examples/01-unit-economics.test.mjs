import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contribution, DEFAULTS } from './01-unit-economics.mjs';

test('$175 blended booking is about $24 contribution (doc §4)', () => {
  const r = contribution(17500);
  assert.equal(r.customerPays, 18725);
  assert.equal(r.netRevenue, 3500);
  assert.equal(r.variable, 1098);           // 573 card + 50 + 175 + 200 + 100
  assert.equal(r.contribution, 2402);
});
test('$130 STR turnover is $16.87 (doc §4)', () => assert.equal(contribution(13000).contribution, 1687));
test('dropping the booking fee to 5% shows the trade-off', () => {
  assert.ok(contribution(17500, { ...DEFAULTS, bookingFeeBps: 500 }).contribution < 2402);
});
