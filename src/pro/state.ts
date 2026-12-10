// Pure rules for the pro area and the application page (pro-flows 7 and 8). `now` is always passed in.

// ---- time windows (provider_rules; the server is the real gate, the page only explains) ----
export const START_BEFORE_MIN = 120;   // can start 2 h before
export const START_AFTER_MIN = 240;    // and up to 4 h after
export const NOTES_BEFORE_MIN = 120;   // access notes from 2 h before
export const NOTES_AFTER_MIN = 12 * 60; // until 12 h after
export const ACCESS_ENDS_MIN = 24 * 60; // the address is gone 24 h after the start
export const REAPPLY_DAYS = 30;
const MIN = 60_000;

const minutesFromStart = (scheduledAt: string, now: Date): number => (now.getTime() - new Date(scheduledAt).getTime()) / MIN;

export type StartWindow = 'early' | 'open' | 'late';
export function startWindow(scheduledAt: string, now: Date): StartWindow {
  const d = minutesFromStart(scheduledAt, now);
  if (d < -START_BEFORE_MIN) return 'early';
  return d > START_AFTER_MIN ? 'late' : 'open';
}

export type NotesWindow = 'later' | 'open' | 'ended';
export function notesWindow(scheduledAt: string, now: Date): NotesWindow {
  const d = minutesFromStart(scheduledAt, now);
  if (d < -NOTES_BEFORE_MIN) return 'later';
  return d > NOTES_AFTER_MIN ? 'ended' : 'open';
}

export const accessEnded = (scheduledAt: string, now: Date): boolean => minutesFromStart(scheduledAt, now) > ACCESS_ENDS_MIN;
/** Handing a job back less than 24 hours before the start is reviewed. */
export const isLateRelease = (scheduledAt: string, now: Date): boolean => new Date(scheduledAt).getTime() - now.getTime() < 24 * 60 * MIN;

// ---- jobs ----
export interface JobRow {
  booking_id: string;
  status: string;
  service: string;
  addons: string[];
  scheduled_at: string;
  zip: string | null;
  county: string | null;
  beds: number | null;
  baths: number | null;
  property_kind: string | null;
  earnings_cents: number;
  pro_assigned_at: string | null;
}

export type JobGroup = 'pending' | 'upcoming' | 'active' | 'past';
export const JOB_GROUPS: JobGroup[] = ['pending', 'upcoming', 'active', 'past'];

export function jobGroup(j: Pick<JobRow, 'status' | 'scheduled_at'>, now: Date): JobGroup {
  if (j.status === 'requested') return new Date(j.scheduled_at).getTime() > now.getTime() ? 'pending' : 'past';
  if (j.status === 'accepted') return 'upcoming';
  if (j.status === 'in_progress') return 'active';
  return 'past';
}

export function groupJobs(rows: JobRow[], now: Date): Record<JobGroup, JobRow[]> {
  const out: Record<JobGroup, JobRow[]> = { pending: [], upcoming: [], active: [], past: [] };
  for (const j of rows) out[jobGroup(j, now)].push(j);
  for (const g of JOB_GROUPS) out[g].sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime());
  return out;
}

/** What an opened job shows (pro-flows 8.3 table). */
export type JobAccess = 'hidden' | 'later' | 'open' | 'ended';
export function jobAccess(j: Pick<JobRow, 'status' | 'scheduled_at'>, now: Date): JobAccess {
  if (j.status === 'requested') return 'hidden';
  if (j.status === 'completed' || j.status === 'cancelled' || j.status === 'expired' || accessEnded(j.scheduled_at, now)) return 'ended';
  const w = notesWindow(j.scheduled_at, now);
  return w === 'later' ? 'later' : w === 'ended' ? 'later' : 'open';
}

// ---- status banners ----
export interface ProStatus {
  role: string | null;
  application_status: string | null;
  active: boolean | null;
  background_check_status: string | null;
  payout_status: string | null;
  accepting_jobs: boolean | null;
  has_availability: boolean | null;
  payments_enabled: boolean | null;
}

export type Banner = 'check' | 'hours' | 'payout' | 'paused' | 'live';
/** One banner at a time, the first that applies. */
export function pickBanner(s: ProStatus): Banner {
  if (s.background_check_status !== 'passed') return 'check';
  if (!s.has_availability) return 'hours';
  if (s.payments_enabled && s.payout_status !== 'enabled') return 'payout';
  if (s.accepting_jobs === false) return 'paused';
  return 'live';
}

// ---- availability ----
export interface AvailRow { id: string; weekday: number; start_min: number; end_min: number }
export const MAX_AVAIL_BLOCKS = 21;
export const PRESETS = [
  { id: 'morning', key: 'avail.block.morning', start: 8 * 60, end: 12 * 60 },
  { id: 'afternoon', key: 'avail.block.afternoon', start: 12 * 60, end: 18 * 60 },
  { id: 'evening', key: 'avail.block.evening', start: 18 * 60, end: 22 * 60 },
] as const;

/** 15-minute steps, 5:00 AM to 11:00 PM. */
export function availSteps(): number[] {
  const out: number[] = [];
  for (let m = 5 * 60; m <= 23 * 60; m += 15) out.push(m);
  return out;
}

export const blocksForDay = (rows: AvailRow[], weekday: number): AvailRow[] =>
  rows.filter((r) => r.weekday === weekday).sort((a, b) => a.start_min - b.start_min);

/** Offer "Same hours Monday to Friday" only on a weekday while all five weekdays are empty. */
export const canOfferSameWeekdays = (rows: AvailRow[], weekday: number): boolean =>
  weekday >= 1 && weekday <= 5 && ![1, 2, 3, 4, 5].some((d) => rows.some((r) => r.weekday === d));

export const isShortBlock = (start: number, end: number): boolean => end > start && end - start < 180;
export const blockOrderOk = (start: number, end: number): boolean => Number.isFinite(start) && Number.isFinite(end) && end > start;

// ---- application ----
/** A US number typed with spaces, dashes or parentheses becomes +1 and ten digits; anything else is null. */
export function normalizeUsPhone(raw: string): string | null {
  let d = raw.replace(/[\s().\-]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return /^[2-9]\d{9}$/.test(d) ? `+1${d}` : null;
}

export const phoneDigits = (e164: string): string => e164.replace(/^\+1/, '');

export interface ApplicationRow { id: string; status: 'submitted' | 'approved' | 'rejected'; reviewed_at: string | null; created_at: string }

export type ApplyState =
  | { kind: 'signedout' }
  | { kind: 'blocked' }
  | { kind: 'form' }
  | { kind: 'pending'; id: string }
  | { kind: 'approved' }
  | { kind: 'rejected'; until: Date }
  | { kind: 'reapply' };

/** Reapply date = reviewed_at plus 30 days (the server enforces the same number from provider_rules). */
export const reapplyDate = (reviewedAt: string): Date => new Date(new Date(reviewedAt).getTime() + REAPPLY_DAYS * 86_400_000);

export function deriveApplyState(input: { signedIn: boolean; role: string | null; latest: ApplicationRow | null }, now: Date): ApplyState {
  if (!input.signedIn) return { kind: 'signedout' };
  if (input.role === 'pro') return { kind: 'approved' };
  if (input.role === 'host' || input.role === 'super_admin') return { kind: 'blocked' };
  const a = input.latest;
  if (!a) return { kind: 'form' };
  if (a.status === 'submitted') return { kind: 'pending', id: a.id };
  if (a.status === 'approved') return { kind: 'approved' };
  // rejected
  const until = a.reviewed_at ? reapplyDate(a.reviewed_at) : new Date(0);
  return until.getTime() > now.getTime() ? { kind: 'rejected', until } : { kind: 'reapply' };
}
