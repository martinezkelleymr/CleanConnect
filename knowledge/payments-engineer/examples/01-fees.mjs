// Example 1: CleanConnect fee math in integer cents.
// Customer pays service + 7% booking fee; pro receives service − 13% commission;
// platform application fee = booking fee + commission (20% take rate). Half-up rounding per line.
export const BOOKING_FEE_BPS = 700, COMMISSION_BPS = 1300;
const pct = (cents, bps) => Math.floor((cents * bps + 5000) / 10000);   // half-up, integers only

export function quote(serviceCents) {
  if (!Number.isSafeInteger(serviceCents) || serviceCents <= 0) throw new RangeError('serviceCents must be a positive integer');
  const bookingFee = pct(serviceCents, BOOKING_FEE_BPS);
  const commission = pct(serviceCents, COMMISSION_BPS);
  const total = serviceCents + bookingFee;
  return { serviceCents, bookingFee, commission, total, applicationFee: bookingFee + commission, proPayout: serviceCents - commission };
}

// Parameters for stripe.paymentIntents.create (destination charge with a hold).
export function paymentIntentParams({ bookingId, serviceCents, proAccount, customer, paymentMethod }) {
  const q = quote(serviceCents);
  return {
    params: {
      amount: q.total, currency: 'usd', customer, payment_method: paymentMethod,
      capture_method: 'manual', off_session: true, confirm: true,
      application_fee_amount: q.applicationFee,
      transfer_data: { destination: proAccount }, on_behalf_of: proAccount,
      metadata: { booking_id: bookingId },
    },
    options: { idempotencyKey: `booking-${bookingId}-hold` },
  };
}
