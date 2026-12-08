// Example 2: Netlify Function for Stripe webhooks: verify with the raw body, dedupe by event id, ack fast.
// Source: https://docs.stripe.com/webhooks
import Stripe from 'stripe';

export function makeWebhook({ stripe, secret, seen, handle }) {
  return async (req) => {
    const raw = await req.text();                                   // raw body, never re-serialized
    let event;
    try { event = stripe.webhooks.constructEvent(raw, req.headers.get('stripe-signature'), secret); }
    catch { return new Response('invalid signature', { status: 400 }); }
    if (await seen.has(event.id)) return new Response('duplicate', { status: 200 });
    await seen.add(event.id);
    switch (event.type) {
      case 'payment_intent.amount_capturable_updated':              // hold placed
      case 'payment_intent.succeeded':                              // captured
      case 'charge.dispute.created':
      case 'account.updated':
        await handle(event);
        break;
      default: break;                                               // ignore others, still 200
    }
    return new Response('ok', { status: 200 });
  };
}

export default makeWebhook({
  stripe: new Stripe(process.env.STRIPE_SECRET_KEY ?? 'sk_test_placeholder'),
  secret: process.env.STRIPE_WEBHOOK_SECRET,
  seen: new Set(),   // app: a Supabase table with a unique event_id (Sets don't survive cold starts)
  handle: async () => {},
});
export const config = { path: '/api/stripe/webhook' };
