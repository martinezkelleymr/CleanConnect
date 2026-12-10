// Pro-side and applicant-side data access: the job RPCs, the pro's own rows, the application. Publishable key plus the
// user's session only (D6). Every write is a narrow RPC, or a table write that a column grant and an RLS policy allow.
import { getSupabase } from '../auth/client';
import { fail, failFrom, type Result } from '../booking/api';
import { cleanName } from '../booking/text';
import type { ErrorContext } from '../booking/errors';
import type { ApplicationRow, AvailRow, JobRow, ProStatus } from './state';

const NOT_CONFIGURED = 'auth.notConfigured.body';
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function myProStatus(): Promise<Result<ProStatus>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('my_pro_status');
  if (error) return failFrom('status', error);
  const row = (Array.isArray(data) ? data[0] : data) as ProStatus | undefined;
  if (!row) return fail('pro.jobs.error.load');
  return { ok: true, data: row };
}

export async function myJobs(): Promise<Result<JobRow[]>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('my_jobs');
  if (error) return failFrom('job', error);
  const rows = ((data ?? []) as JobRow[]).map((r) => ({ ...r, baths: num(r.baths), earnings_cents: Number(r.earnings_cents) }));
  return { ok: true, data: rows };
}

/** The address and notes. Kept in memory by the caller only: never in storage, a cache or the URL (W4-5). */
export interface JobAccessData { address_line: string | null; zip: string | null; customer_name: string; scheduled_at: string; access_notes: string | null }

export async function getJobAccess(bookingId: string): Promise<Result<JobAccessData>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc('get_job_access', { p_booking_id: bookingId });
  if (error) return failFrom('job', error);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
  if (!row) return fail('pro.err.gone', 'not_found');
  return {
    ok: true,
    data: {
      address_line: typeof row.address_line === 'string' ? row.address_line : null,
      zip: typeof row.zip === 'string' ? row.zip : null,
      customer_name: cleanName(row.customer_name, 60),
      scheduled_at: String(row.scheduled_at),
      access_notes: typeof row.access_notes === 'string' ? row.access_notes : null,
    },
  };
}

export type JobAction = 'accept_job' | 'start_job' | 'complete_job' | 'release_job';

export async function jobAction(action: JobAction, bookingId: string): Promise<Result<string>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.rpc(action, { p_booking_id: bookingId });
  if (error) return failFrom('job', error);
  return { ok: true, data: String(data) };
}

// ---- the pro's own rows ----
export interface OwnPro {
  id: string; public_name: string | null; bio: string | null; languages: string[]; years_experience: number | null;
  service_zips: string[]; active: boolean; services: string[];
}

export async function getOwnPro(uid: string): Promise<Result<OwnPro | null>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const [p, s] = await Promise.all([
    sb.from('pros').select('id, public_name, bio, languages, years_experience, service_zips, active').eq('id', uid).limit(1),
    sb.from('pro_services').select('service').eq('pro_id', uid),
  ]);
  if (p.error) return failFrom('profile', p.error);
  if (s.error) return failFrom('profile', s.error);
  const row = (p.data ?? [])[0] as Omit<OwnPro, 'services'> | undefined;
  if (!row) return { ok: true, data: null };
  return { ok: true, data: { ...row, languages: row.languages ?? [], service_zips: row.service_zips ?? [], services: (s.data ?? []).map((r) => (r as { service: string }).service) } };
}

export interface ProfileInput {
  public_name: string; bio: string | null; languages: string[]; years_experience: number | null; service_zips: string[]; services: string[];
}

/** Writes the pros row first (its trigger checks the ZIPs), then the pro_services differences. */
export async function saveOwnPro(uid: string, input: ProfileInput, current: string[]): Promise<Result<true>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { services, ...fields } = input;
  const up = await sb.from('pros').update(fields).eq('id', uid);
  if (up.error) return failFrom('profile', up.error);
  const add = services.filter((s) => !current.includes(s));
  const del = current.filter((s) => !services.includes(s));
  if (add.length) {
    const r = await sb.from('pro_services').insert(add.map((service) => ({ service })));
    if (r.error) return failFrom('profile', r.error);
  }
  if (del.length) {
    const r = await sb.from('pro_services').delete().eq('pro_id', uid).in('service', del);
    if (r.error) return failFrom('profile', r.error);
  }
  return { ok: true, data: true };
}

export async function setAcceptingJobs(uid: string, value: boolean): Promise<Result<true>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { error } = await sb.from('pros').update({ accepting_jobs: value }).eq('id', uid);
  if (error) return failFrom('status', error);
  return { ok: true, data: true };
}

// ---- availability ----
export async function listAvailability(): Promise<Result<AvailRow[]>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.from('pro_availability').select('id, weekday, start_min, end_min').order('weekday').order('start_min');
  if (error) return failFrom('hours', error);
  return { ok: true, data: (data ?? []) as AvailRow[] };
}

export async function addAvailability(blocks: Array<{ weekday: number; start_min: number; end_min: number }>): Promise<Result<AvailRow[]>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb.from('pro_availability').insert(blocks).select('id, weekday, start_min, end_min');
  if (error) return failFrom('hours', error);
  return { ok: true, data: (data ?? []) as AvailRow[] };
}

export async function removeAvailability(id: string): Promise<Result<true>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { error } = await sb.from('pro_availability').delete().eq('id', id);
  if (error) return failFrom('hours', error);
  return { ok: true, data: true };
}

// ---- the application ----
export interface ApplicationDraft {
  legal_name: string; phone: string; service_zips: string[]; services: string[]; languages: string[];
  years_experience: number | null; bio: string | null; has_own_supplies: boolean;
}
export type ApplicationFull = ApplicationRow & Partial<ApplicationDraft>;

export async function latestApplication(): Promise<Result<ApplicationFull | null>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { data, error } = await sb
    .from('pro_applications')
    .select('id, status, reviewed_at, created_at, legal_name, phone, service_zips, services, languages, years_experience, bio, has_own_supplies')
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) return failFrom('apply', error);
  return { ok: true, data: ((data ?? [])[0] as ApplicationFull | undefined) ?? null };
}

export async function submitApplication(a: ApplicationDraft): Promise<Result<true>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  // The two consent columns are check-constrained to true: the page only gets here with both boxes ticked.
  const { error } = await sb.from('pro_applications').insert({ ...a, consents_to_check: true, contractor_ack: true });
  if (error) return failFrom('apply', error);
  return { ok: true, data: true };
}

export async function withdrawApplication(id: string): Promise<Result<true>> {
  const sb = getSupabase();
  if (!sb) return fail(NOT_CONFIGURED);
  const { error } = await sb.from('pro_applications').delete().eq('id', id).eq('status', 'submitted');
  if (error) return failFrom('apply', error);
  return { ok: true, data: true };
}

export type { ErrorContext };
