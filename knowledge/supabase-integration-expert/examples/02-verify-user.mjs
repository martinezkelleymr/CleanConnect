// Example 2: a Netlify Function that verifies the caller's Supabase session
// before doing a privileged write with the secret key.
// Sources: https://supabase.com/docs/reference/javascript/auth-getuser
//          https://docs.netlify.com/build/functions/get-started/
// supabase.auth.getUser(jwt) calls GET /auth/v1/user with the token; this example
// makes that call with fetch so it runs with no dependencies. In the app, use
// @supabase/supabase-js: createClient(url, secretKey).auth.getUser(token).

const env = (name) => (globalThis.Netlify?.env.get(name) ?? process.env[name]);

export async function getUser(token) {
  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, {
    headers: { apikey: env('SUPABASE_PUBLISHABLE_KEY'), Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;          // expired, revoked or forged token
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

  // Privileged write with the secret key, scoped by the verified user id (never by client input).
  const res = await fetch(
    `${env('SUPABASE_URL')}/rest/v1/bookings?id=eq.${bookingId}&customer_id=eq.${user.id}&status=eq.requested`,
    {
      method: 'PATCH',
      headers: {
        apikey: env('SUPABASE_SECRET_KEY'),
        Authorization: `Bearer ${env('SUPABASE_SECRET_KEY')}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({ status: 'cancelled' }),
    },
  );
  const rows = await res.json();
  if (rows.length === 0) return Response.json({ error: 'not found' }, { status: 404 });
  return Response.json({ id: rows[0].id, status: rows[0].status }); // no service-role data leaks
};

export const config = { path: '/api/bookings/cancel' };
