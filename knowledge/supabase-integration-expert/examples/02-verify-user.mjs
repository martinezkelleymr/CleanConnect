// Example 2: a Netlify Function that verifies the caller's Supabase session and then writes AS THAT USER,
// under RLS. There is no secret key and no service_role (decision D6): the function only knows
// SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, and forwards the caller's own access token.
// Sources: https://supabase.com/docs/reference/javascript/auth-getuser
//          https://supabase.com/docs/guides/database/postgres/row-level-security
//          https://docs.netlify.com/build/functions/get-started/
// supabase.auth.getUser(jwt) calls GET /auth/v1/user with the token; this example makes that call
// (and the REST write) with fetch so it runs with no dependencies. In the app, build a client per request:
//   createClient(url, publishableKey, { global: { headers: { Authorization: `Bearer ${token}` } },
//                                       auth: { persistSession: false, autoRefreshToken: false } })
// Ordinary requests may use getClaims() (ES256/JWKS, no network call); getUser() is used here because
// it also catches revoked sessions (and super_admin actions need it).
// The write relies on RLS (see 01-bookings-rls.sql: "customer cancels own requested booking").
// An RLS-blocked PATCH is NOT an error: PostgREST answers 200 with [] , which we turn into 404.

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

export default async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const token = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return Response.json({ error: 'missing token' }, { status: 401 });
  const user = await getUser(token);
  if (!user) return Response.json({ error: 'invalid session' }, { status: 401 });

  const { bookingId } = await req.json();
  if (typeof bookingId !== 'string' || !/^[0-9a-f-]{36}$/.test(bookingId))
    return Response.json({ error: 'bad bookingId' }, { status: 400 });

  // The write runs as the user. Ownership is enforced by RLS, not by a filter we add, so a stranger
  // cannot cancel someone else's booking even if the filter below were wrong.
  const res = await fetch(
    `${env('SUPABASE_URL')}/rest/v1/bookings?id=eq.${bookingId}&status=eq.requested`,
    {
      method: 'PATCH',
      headers: headers(token, { 'Content-Type': 'application/json', Prefer: 'return=representation' }),
      body: JSON.stringify({ status: 'cancelled' }),
    },
  );
  if (!res.ok) return Response.json({ error: 'write failed' }, { status: 502 }); // never forward upstream error text
  const rows = await res.json();
  if (rows.length === 0) return Response.json({ error: 'not found' }, { status: 404 }); // missing, not yours, or not cancellable
  return Response.json({ id: rows[0].id, status: rows[0].status }); // only safe fields
};

export const config = { path: '/api/bookings/cancel' };
