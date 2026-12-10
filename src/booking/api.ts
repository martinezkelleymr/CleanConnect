// Booking data access from the browser. Publishable key + the user's session only (D6):
// every read runs under RLS, every write goes through a table grant + policy or a security definer RPC.
// Money is integer cents and always comes from the database (quote_price / create_booking), never from the page.
import { getSupabase } from '../auth/client';
import { errorWord, messageKeyFor, type ErrorContext, type ErrorWord } from './errors';
import { cleanName } from './text';

export interface ServicePrice {
  code: string;
  kind: 'service' | 'addon';
  price_cents: number;
  per_bed_cents: number;
  per_bath_cents: number;
  is_test_value: boolean;
}

export interface Property {
  id: string;
  kind: string | null;
  address_line: string | null;
  zip: string | null;
  beds: number | null;
  baths: number | null;
}

export interface NewProperty {
  kind: 'home' | 'str' | 'rental' | 'investment';
  address_line: string;
  zip: string;
  beds: number;
  baths: number;
}

export interface Quote {
  price_cents: number;
  booking_fee_cents: number;
  total_cents: number;
}

/** The pro on a booking, as the customer may read it (public columns only, never a phone or an email). */
export interface BookingPro {
  public_name: string | null;
  rating: number | null;
  reviews_count: number;
  jobs_completed: number;
  languages: string[];
  active: boolean;
}

export interface Booking {
  id: string;
  service: string;
  addons: string[];
  scheduled_at: string;
  status: string;
  price_cents: number;
  booking_fee_cents: number;
  total_cents: number;
  property_id: string;
  pro_id: string | null;
  pro_assigned_at: string | null;
  pro_declined_at: string | null;
  property: { address_line: string | null; zip: string | null } | null;
  pro: BookingPro | null;
}

/** `word` is the server word (or network) behind a failure, so a page can branch on it before showing the key. */
export type Result<T> = { ok: true; data: T } | { ok: false; messageKey: string; word?: ErrorWord };

export const fail = <T>(messageKey: string, word?: ErrorWord): Result<T> => ({ ok: false, messageKey, word });
export const failFrom = <T>(ctx: ErrorContext, e: unknown): Result<T> => {
  const word = errorWord(e);
  return { ok: false, messageKey: messageKeyFor(ctx, word), word };
};

/** Maps a Postgres / PostgREST error to a user-facing i18n key. The word is matched first (errors.ts). */
export function mapBookingError(e: unknown): string {
  const word = errorWord(e);
  return word === 'fee_applies' || word === 'invalid_transition' ? messageKeyFor('cancel', word) : messageKeyFor('book', word);
}

export async function getPrices(): Promise<Result<ServicePrice[]>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb
    .from('service_prices')
    .select('code, kind, price_cents, per_bed_cents, per_bath_cents, is_test_value')
    .order('price_cents');
  if (error) return failFrom('book', error);
  return { ok: true, data: (data ?? []) as ServicePrice[] };
}

export async function getQuote(service: string, beds: number, baths: number, addons: string[]): Promise<Result<Quote>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb.rpc('quote_price', { p_service: service, p_beds: beds, p_baths: baths, p_addons: addons });
  if (error) return failFrom('book', error);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return fail('book.error.generic');
  return { ok: true, data: row as Quote };
}

export async function listProperties(): Promise<Result<Property[]>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb
    .from('properties')
    .select('id, kind, address_line, zip, beds, baths')
    .order('created_at', { ascending: false });
  if (error) return failFrom('book', error);
  return { ok: true, data: (data ?? []) as Property[] };
}

export async function addProperty(p: NewProperty): Promise<Result<Property>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  // owner_id defaults to auth.uid(); the insert policy checks it.
  const { data, error } = await sb
    .from('properties')
    .insert({ kind: p.kind, address_line: p.address_line.trim(), zip: p.zip.trim(), beds: p.beds, baths: p.baths })
    .select('id, kind, address_line, zip, beds, baths')
    .single();
  if (error || !data) return failFrom('book', error);
  return { ok: true, data: data as Property };
}

export async function createBooking(
  propertyId: string, service: string, scheduledAt: Date, addons: string[],
): Promise<Result<{ booking_id: string } & Quote>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb.rpc('create_booking', {
    p_property_id: propertyId, p_service: service, p_scheduled_at: scheduledAt.toISOString(), p_addons: addons,
  });
  if (error) return failFrom('book', error);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return fail('book.error.generic');
  return { ok: true, data: row as { booking_id: string } & Quote };
}

export async function listBookings(): Promise<Result<Booking[]>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb
    .from('bookings')
    .select('id, service, addons, scheduled_at, status, price_cents, booking_fee_cents, total_cents, property_id, pro_id, pro_assigned_at, pro_declined_at, property:properties(address_line, zip), pro:pros(public_name, rating, reviews_count, jobs_completed, languages, active)')
    .order('scheduled_at', { ascending: false });
  if (error) return failFrom('book', error);
  const rows = (data ?? []) as unknown as Booking[];
  for (const b of rows) if (b.pro) b.pro = { ...b.pro, public_name: cleanName(b.pro.public_name, 40) || null };
  return { ok: true, data: rows };
}

export async function cancelBooking(id: string): Promise<Result<string>> {
  const sb = getSupabase();
  if (!sb) return fail('auth.notConfigured.body');
  const { data, error } = await sb.rpc('cancel_booking', { p_booking: id });
  if (error) return failFrom('cancel', error);
  return { ok: true, data: String(data) };
}
