import { test } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { makeWebhook } from './02-webhook.mjs';

const stripe = new Stripe('sk_test_placeholder');
const secret = 'whsec_test_secret';
const handled = [];
const hook = makeWebhook({ stripe, secret, seen: new Set(), handle: async (e) => handled.push(e.id) });
const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'payment_intent.succeeded', data: { object: { id: 'pi_1' } } });
const send = (body, sig) => hook(new Request('https://x/api/stripe/webhook', { method: 'POST', body, headers: { 'stripe-signature': sig } }));

test('accepts a correctly signed event once', async () => {
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal((await send(payload, sig)).status, 200);
  assert.equal(await (await send(payload, sig)).text(), 'duplicate');
  assert.deepEqual(handled, ['evt_1']);
});
test('rejects a wrong secret and a modified body', async () => {
  const bad = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_other' });
  assert.equal((await send(payload, bad)).status, 400);
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal((await send(payload.replace('pi_1', 'pi_2'), sig)).status, 400);
});
test('rejects a replayed old signature (300 s tolerance)', async () => {
  const old = stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal((await send(payload, old)).status, 400);
});
