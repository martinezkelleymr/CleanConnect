// Marketplace reads and writes for customers and visitors: public pros, service areas, available pros, assign_pro,
// the D11 flag. Publishable key plus the caller's session only (D6); every read runs under RLS and column grants.
import { getSupabase } from '../auth/client';
import { fail, failFrom, type Result } from './api';
import { cleanName } from './text';
import type { ErrorContext } from './errors';

export const COUNTIES = ['miami_dade', 'broward', 'palm_beach'] as const;
export type County = (typeof COUNTIES)[number];
export const LANGUAGES = ['en', 'es', 'ht', 'pt', 'fr'] as const;
export const PAGE_SIZE = 20;

export interface ServiceArea { zip: string; county: County; city: string }

export interface PublicPro {
  id: string;
  public_name: string;
  bio: string | null;
  rating: number | null;
  reviews_count: number;
  jobs_completed: number;
  languages: string[];
  years_experience: number | null;
  service_zips: string[];
  services: string[];
}

export interface AvailablePro {
  pro_id: string;
  public_name: string;
  rating: number | null;
  reviews_count: number;
  jobs_completed: number;
  languages: string[];
  years_experience: number | null;
}

const NOT_CONFIGURED = 'auth.notConfigured.body';

export async function listServiceAreas(): Promise<Result<ServiceArea[]>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.from('service_areas').select('zip, county, city').order('zip');
  if (error) return failFrom('generic', error);
  return { ok: true, data: (data ?? []) as ServiceArea[] };
}

/** F13: is this ZIP in service_areas? A lookup that fails is an error, never "not served". */
export async function isZipServed(zip: string): Promise<Result<boolean>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.from('service_areas').select('zip').eq('zip', zip.trim()).limit(1);
  if (error) return failFrom('generic', error);
  return { ok: true, data: (data ?? []).length > 0 };
}

export interface ProFilters { county?: County | null; service?: string | null; language?: string | null }

interface ProRowRaw {
  id: string; public_name: string | null; bio: string | null; rating: number | string | null; reviews_count: number;
  jobs_completed: number; languages: string[] | null; years_experience: number | null; service_zips: string[] | null;
  services?: Array<{ service: string }> | null;
}

const num = (v: number | string | null): number | null => (v === null || v === undefined ? null : Number(v));

function toPublicPro(r: ProRowRaw): PublicPro {
  return {
    id: r.id,
    public_name: cleanName(r.public_name, 40),
    bio: r.bio,
    rating: num(r.rating),
    reviews_count: r.reviews_count ?? 0,
    jobs_completed: r.jobs_completed ?? 0,
    languages: r.languages ?? [],
    years_experience: r.years_experience,
    service_zips: r.service_zips ?? [],
    services: (r.services ?? []).map((s) => s.service),
  };
}

const PRO_COLUMNS = 'id, public_name, bio, rating, reviews_count, jobs_completed, languages, years_experience, service_zips';

/**
 * One page of listed pros. Fetches PAGE_SIZE + 1 rows so the caller knows whether another page exists.
 * Ordering is a table read (rating, then jobs); the exact "reviewed pros first" order needs a server function.
 * `countyZips` are the ZIPs of the chosen county (from service_areas).
 */
export async function listPublicPros(f: ProFilters, offset: number, countyZips: string[]): Promise<Result<{ pros: PublicPro[]; more: boolean }>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  // `svc` is the filter embed (inner join), `services` lists every service of the pro whatever the filter says.
  const select = f.service
    ? `${PRO_COLUMNS}, svc:pro_services!inner(service), services:pro_services(service)`
    : `${PRO_COLUMNS}, services:pro_services(service)`;
  let q = sb.from('pros').select(select).eq('active', true);
  if (f.service) q = q.eq('svc.service', f.service);
  if (f.language) q = q.contains('languages', [f.language]);
  if (f.county) q = q.overlaps('service_zips', countyZips.length ? countyZips : ['00000']);
  q = q.order('rating', { ascending: false, nullsFirst: false }).order('jobs_completed', { ascending: false }).order('public_name');
  const { data, error } = await q.range(offset, offset + PAGE_SIZE);
  if (error) return failFrom('generic', error);
  const rows = ((data ?? []) as unknown as ProRowRaw[]).map(toPublicPro).filter((p) => p.public_name);
  return { ok: true, data: { pros: rows.slice(0, PAGE_SIZE), more: (data ?? []).length > PAGE_SIZE } };
}

/** null = not found (unknown id, inactive pro: one answer). */
export async function getPublicPro(id: string): Promise<Result<PublicPro | null>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.from('pros').select(`${PRO_COLUMNS}, services:pro_services(service)`).eq('id', id).eq('active', true).limit(1);
  if (error) return failFrom('generic', error);
  const row = ((data ?? []) as unknown as ProRowRaw[])[0];
  return { ok: true, data: row && cleanName(row.public_name, 40) ? toPublicPro(row) : null };
}

export async function listAvailablePros(propertyId: string, service: string, at: Date, ctx: ErrorContext = 'book'): Promise<Result<AvailablePro[]>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('list_available_pros', { p_property_id: propertyId, p_service: service, p_scheduled_at: at.toISOString() });
  if (error) return failFrom(ctx, error);
  const rows = ((data ?? []) as Array<AvailablePro & { rating: number | string | null }>).map((r) => ({
    ...r, rating: num(r.rating), public_name: cleanName(r.public_name, 40),
  })).filter((r) => r.public_name);
  return { ok: true, data: rows };
}

export async function assignPro(bookingId: string, proId: string): Promise<Result<string>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('assign_pro', { p_booking_id: bookingId, p_pro_id: proId });
  if (error) return failFrom('assign', error);
  // Refusals come back as data (so failed tries count toward the rate limit); only 'assigned' is success.
  if (data !== 'assigned') return failFrom('assign', { message: String(data) });
  return { ok: true, data: 'assigned' };
}

/** "Any available pro": sends a pending booking back to the lead's queue. Idempotent. Refusals arrive as data, like assign_pro. */
export async function unassignPro(bookingId: string): Promise<Result<'unassigned'>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('unassign_pro', { p_booking_id: bookingId });
  if (error) return failFrom('assign', error);
  if (data !== 'unassigned') return failFrom('assign', { message: String(data) });
  return { ok: true, data: 'unassigned' };
}

/** D11: true while payments are on (open-request cap 3), false while off (cap 10). Null if the call failed. */
export async function paymentsEnabled(): Promise<boolean | null> {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb.rpc('payments_enabled');
    if (error || typeof data !== 'boolean') return null;
    return data;
  } catch {
    return null;
  }
}
