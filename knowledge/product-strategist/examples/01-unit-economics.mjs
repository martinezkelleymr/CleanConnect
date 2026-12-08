// Example 1: contribution margin per booking, reproducing docs/01-business-model.md §4.
// All money in integer cents. Assumptions are parameters so strategy changes are explicit.
export const DEFAULTS = {
  bookingFeeBps: 700, commissionBps: 1300,
  cardBps: 290, cardFixedCents: 30,            // Stripe US cards: 2.9% + 30¢ on what the customer pays
  connectCents: 50,                            // payout + account fees, budget [A]
  reserveBps: 100,                             // damage/claims reserve + insurance, 1% of GMV [A]
  supportCents: 200, guaranteeCents: 100,      // [A]
};
const pct = (c, bps) => Math.round((c * bps) / 10000);

export function contribution(aovCents, a = DEFAULTS) {
  const bookingFee = pct(aovCents, a.bookingFeeBps), commission = pct(aovCents, a.commissionBps);
  const customerPays = aovCents + bookingFee;
  const netRevenue = bookingFee + commission;
  const variable = pct(customerPays, a.cardBps) + a.cardFixedCents + a.connectCents
    + pct(aovCents, a.reserveBps) + a.supportCents + a.guaranteeCents;
  return { customerPays, netRevenue, variable, contribution: netRevenue - variable, marginOfGmv: (netRevenue - variable) / aovCents };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [name, aov] of [['Blended', 17500], ['STR turnover', 13000]]) {
    const r = contribution(aov);
    const usd = (c) => `$${(c / 100).toFixed(2)}`;
    console.log(`${name.padEnd(13)} AOV ${usd(aov)} -> net ${usd(r.netRevenue)}, variable ${usd(r.variable)}, contribution ${usd(r.contribution)} (${(r.marginOfGmv * 100).toFixed(1)}% of GMV)`);
  }
}
