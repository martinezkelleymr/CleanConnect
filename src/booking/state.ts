// Display state of a booking for the customer (pro-flows 6). Pure: pass `now` in, no DOM, no network.
// An expired request can still read `requested` in the database (expiry is lazy), so the client derives it (F11).

export interface BookingRow {
  id: string;
  status: string;
  pro_id: string | null;
  pro_assigned_at: string | null;
  pro_declined_at: string | null;
  scheduled_at: string;
}

export type BookingState =
  | 'unassigned' | 'declined' | 'pending' | 'pending_slow' | 'accepted' | 'in_progress' | 'completed'
  | 'expired' | 'cancelled' | 'disputed';

/** A pending assignment becomes "slow" after this many hours (the lead's "stuck" mark, provider_rules). */
export const SLOW_HOURS = 12;

export function deriveBookingState(b: BookingRow, now: Date): BookingState {
  switch (b.status) {
    case 'cancelled': return 'cancelled';
    case 'expired': return 'expired';
    case 'completed': return 'completed';
    case 'in_progress': return 'in_progress';
    case 'disputed': return 'disputed';
    case 'accepted': return 'accepted';
    case 'requested': {
      if (new Date(b.scheduled_at).getTime() <= now.getTime()) return 'expired'; // F11
      if (b.pro_id) {
        const since = b.pro_assigned_at ? new Date(b.pro_assigned_at).getTime() : NaN;
        return Number.isFinite(since) && now.getTime() - since >= SLOW_HOURS * 3_600_000 ? 'pending_slow' : 'pending';
      }
      return b.pro_declined_at ? 'declined' : 'unassigned';
    }
    default: return 'cancelled';
  }
}

/** Open = waiting for a pro, or confirmed and not started (the cap counts exactly these). */
export const OPEN_STATES: ReadonlySet<BookingState> = new Set(['unassigned', 'declined', 'pending', 'pending_slow', 'accepted']);
export const countOpen = (rows: BookingRow[], now: Date): number => rows.filter((b) => OPEN_STATES.has(deriveBookingState(b, now))).length;

export const CANCELLABLE: ReadonlySet<BookingState> = new Set(['unassigned', 'declined', 'pending', 'pending_slow', 'accepted']);
export const CAN_CHOOSE: ReadonlySet<BookingState> = new Set(['unassigned', 'declined', 'pending', 'pending_slow']);

/** Upcoming first (soonest first), then past ones (newest first). */
export function sortBookings<T extends { scheduled_at: string }>(rows: T[], now: Date): T[] {
  const t = now.getTime();
  const at = (r: T): number => new Date(r.scheduled_at).getTime();
  const up = rows.filter((r) => at(r) > t).sort((a, b) => at(a) - at(b));
  const past = rows.filter((r) => at(r) <= t).sort((a, b) => at(b) - at(a));
  return [...up, ...past];
}

export interface LiveNote { key: string; name?: string }

/**
 * One polite message for the changes between two loads (pro-flows 6.2 "Live updates"). First match wins, so a
 * burst of changes is announced once. `nameOf` gives the public name of the booking's pro.
 */
export function liveNote(prev: Map<string, BookingState>, next: Map<string, BookingState>, nameOf: (id: string) => string): LiveNote | null {
  for (const [id, now] of next) {
    const was = prev.get(id);
    if (!was || was === now) continue;
    const pendingBefore = was === 'pending' || was === 'pending_slow';
    if (now === 'accepted' && pendingBefore) return { key: 'bookings.live.accepted', name: nameOf(id) };
    if (now === 'in_progress' && was === 'accepted') return { key: 'bookings.live.started', name: nameOf(id) };
    if (now === 'completed' && (was === 'in_progress' || was === 'accepted')) return { key: 'bookings.live.completed' };
    if (now === 'declined' && (pendingBefore || was === 'accepted')) return { key: 'booking.pro.declined' };
    if ((now === 'pending' || now === 'pending_slow') && (was === 'unassigned' || was === 'declined')) {
      return { key: 'bookings.live.assigned', name: nameOf(id) };
    }
  }
  return null;
}
