// Example 2: a Netlify Function that verifies the caller's Supabase session and then acts AS THAT USER.
// There is no secret key and no service_role (decision D6): the function only knows SUPABASE_URL and
// SUPABASE_PUBLISHABLE_KEY, and forwards the caller's own access token.
// Sources: https://supabase.com/docs/reference/javascript/auth-getuser
//          https://supabase.com/docs/reference/javascript/rpc
//          https://supabase.com/docs/guides/database/functions
//          https://docs.netlify.com/build/functions/get-started/
// supabase.auth.getUser(jwt) calls GET /auth/v1/user with the token, and supabase.rpc(name, args) is
// POST /rest/v1/rpc/<name>; this example makes both calls with fetch so it runs with no dependencies.
// In the app, build a client per request:
//   createClient(url, publishableKey, { global: { headers: { Authorization: `Bearer ${token}` } },
//                                       auth: { persistSession: false, autoRefreshToken: false } })
// Ordinary requests may use getClaims() (ES256/JWKS, no network call); getUser() is used here because
// it also catches revoked sessions (and super_admin actions need it).
// The write is NOT a direct PATCH on bookings: authenticated has SELECT only there (a PATCH would fail with
// 42501). It goes through the narrow RPC public.cancel_booking(p_booking) in 01-bookings-rls.sql, which
// runs as security definer and checks inside that the caller is the booking's customer and that the
// status is still 'requested' or 'accepted'. The function is not the wall; Postgres is.
// PostgREST reports an RPC exception as a JSON body with the SQLSTATE in `code`; we map that code (not
// the upstream message, which is never forwarded) to our own HTTP status:
//   P0002 not_found (missing or not yours) -> 404     55000 bad state (started/done/cancelled) -> 409
//   28000 no auth.uid() in the token       -> 401     42501 no execute grant                   -> 403
//   anything else                          -> 502

const env = (name) => (globalThis.Netlify?.env.get(name) ?? process.env[name]);

const headers = (token, extra = {}) => ({
  apikey: env('SUPABASE_PUBLISHABLE_KEY'),   // the only key there is
  Authorization: `Bearer ${token}`,          // the caller's own access token
  ...extra,
});

export async function getUser(token) {
  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, { headers: headers(token) });
  if (!res.ok) return null;          // expired, revoked or forged token (a tampered JWT gives 403 bad_jwt)
  return res.json();                  // { id, email, app_metadata, ... }
}

// SQLSTATE raised by public.cancel_booking -> [HTTP status, safe public message]
const RPC_ERRORS = {
  P0002: [404, 'not found'],                      // missing or not the caller's: indistinguishable on purpose
  55000: [409, 'booking can no longer be cancelled'],
  28000: [401, 'invalid session'],
  42501: [403, 'forbidden'],
};

export default async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return Response.json({ error: 'missing token' }, { status: 401 });
  const user = await getUser(token);
  if (!user) return Response.json({ error: 'invalid session' }, { status: 401 });

  const { bookingId } = await req.json();
  if (typeof bookingId !== 'string' || !/^[0-9a-f-]{36}$/.test(bookingId))
    return Response.json({ error: 'bad bookingId' }, { status: 400 });

  // The write runs as the user, through the RPC. Ownership and status are enforced inside Postgres,
  // so a stranger cannot cancel someone else's booking even if this function were wrong.
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/cancel_booking`, {
    method: 'POST',
    headers: headers(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ p_booking: bookingId }),
  });
  if (!res.ok) {
    const code = (await res.json().catch(() => ({}))).code;
    const [status, error] = RPC_ERRORS[code] ?? [502, 'write failed'];   // never forward upstream error text
    return Response.json({ error }, { status });
  }
  return Response.json({ id: bookingId, status: await res.json() });      // the RPC returns the new status: 'cancelled'
};

export const config = { path: '/api/bookings/cancel' };
