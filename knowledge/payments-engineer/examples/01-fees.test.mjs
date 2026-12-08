import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote, paymentIntentParams } from './01-fees.mjs';
test('the $175 base case from docs/01-business-model.md', () => {
  assert.deepEqual(quote(17500), { serviceCents: 17500, bookingFee: 1225, commission: 2275, total: 18725, applicationFee: 3500, proPayout: 15225 });
});
test('money is conserved for every price', () => {
  for (let c = 1; c <= 100000; c += 37) {
    const q = quote(c);
    assert.equal(q.total, q.proPayout + q.applicationFee, `cents ${c}`);
    for (const v of Object.values(q)) assert.ok(Number.isInteger(v));
  }
});
test('half-up rounding on odd cents', () => assert.equal(quote(13050).bookingFee, 914));   // 913.5 → 914
test('rejects floats and non-positive amounts', () => {
  assert.throws(() => quote(175.5), RangeError);
  assert.throws(() => quote(0), RangeError);
});
test('payment intent is a destination charge on hold with an idempotency key', () => {
  const { params, options } = paymentIntentParams({ bookingId: 'b1', serviceCents: 17500, proAccount: 'acct_1', customer: 'cus_1', paymentMethod: 'pm_1' });
  assert.equal(params.capture_method, 'manual');
  assert.equal(params.amount - params.application_fee_amount, 15225);
  assert.deepEqual(params.transfer_data, { destination: 'acct_1' });
  assert.equal(options.idempotencyKey, 'booking-b1-hold');
});
