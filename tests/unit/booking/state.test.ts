import { describe, expect, it } from 'vitest';
import { countOpen, deriveBookingState, liveNote, sortBookings, type BookingRow, type BookingState } from '../../../src/booking/state';

const NOW = new Date('2026-12-10T15:00:00Z');
const row = (o: Partial<BookingRow> = {}): BookingRow => ({
  id: 'b1', status: 'requested', pro_id: null, pro_assigned_at: null, pro_declined_at: null, scheduled_at: '2026-12-20T14:00:00Z', ...o,
});

describe('deriveBookingState', () => {
  it('requested with no pro is unassigned', () => expect(deriveBookingState(row(), NOW)).toBe('unassigned'));
  it('requested with a pro is pending, and slow after 12 hours', () => {
    expect(deriveBookingState(row({ pro_id: 'p', pro_assigned_at: '2026-12-10T10:00:00Z' }), NOW)).toBe('pending');
    expect(deriveBookingState(row({ pro_id: 'p', pro_assigned_at: '2026-12-10T03:00:00Z' }), NOW)).toBe('pending_slow');
    expect(deriveBookingState(row({ pro_id: 'p', pro_assigned_at: '2026-12-10T03:00:01Z' }), NOW)).toBe('pending');
  });
  it('a pro who declined (pro_declined_at set, no pro) is declined, not unassigned', () => {
    expect(deriveBookingState(row({ pro_declined_at: '2026-12-10T12:00:00Z' }), NOW)).toBe('declined');
  });
  it('F11: a requested row whose time has passed is Expired, with or without a pro', () => {
    expect(deriveBookingState(row({ scheduled_at: '2026-12-10T14:59:59Z' }), NOW)).toBe('expired');
    expect(deriveBookingState(row({ scheduled_at: '2026-12-10T15:00:00Z' }), NOW)).toBe('expired');
    expect(deriveBookingState(row({ scheduled_at: '2026-12-09T10:00:00Z', pro_id: 'p', pro_assigned_at: '2026-12-08T10:00:00Z' }), NOW)).toBe('expired');
    expect(deriveBookingState(row({ scheduled_at: '2026-12-09T10:00:00Z', pro_declined_at: '2026-12-08T10:00:00Z' }), NOW)).toBe('expired');
  });
  it('keeps the database state for every other status', () => {
    const states: Record<string, BookingState> = {
      accepted: 'accepted', in_progress: 'in_progress', completed: 'completed', cancelled: 'cancelled', expired: 'expired', disputed: 'disputed',
    };
    for (const [status, want] of Object.entries(states)) expect(deriveBookingState(row({ status, scheduled_at: '2026-12-01T10:00:00Z' }), NOW)).toBe(want);
  });
});

describe('countOpen (the cap counts waiting and confirmed-not-started, never derived Expired)', () => {
  it('counts unassigned, declined, pending and accepted', () => {
    const rows = [
      row({ id: '1' }), row({ id: '2', pro_declined_at: '2026-12-10T00:00:00Z' }), row({ id: '3', pro_id: 'p' }),
      row({ id: '4', status: 'accepted' }), row({ id: '5', status: 'in_progress' }), row({ id: '6', status: 'completed' }),
      row({ id: '7', scheduled_at: '2026-12-01T00:00:00Z' }), row({ id: '8', status: 'cancelled' }),
    ];
    expect(countOpen(rows, NOW)).toBe(4);
  });
});

describe('sortBookings', () => {
  it('upcoming soonest first, then past newest first', () => {
    const r = [
      { id: 'a', scheduled_at: '2026-12-01T00:00:00Z' }, { id: 'b', scheduled_at: '2026-12-25T00:00:00Z' },
      { id: 'c', scheduled_at: '2026-12-12T00:00:00Z' }, { id: 'd', scheduled_at: '2026-11-01T00:00:00Z' },
    ];
    expect(sortBookings(r, NOW).map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
  });
});

describe('liveNote: one message for what changed between two loads', () => {
  const m = (o: Record<string, BookingState>) => new Map(Object.entries(o));
  const name = () => 'Ana R.';
  it('accepted', () => expect(liveNote(m({ x: 'pending' }), m({ x: 'accepted' }), name)).toEqual({ key: 'bookings.live.accepted', name: 'Ana R.' }));
  it('started', () => expect(liveNote(m({ x: 'accepted' }), m({ x: 'in_progress' }), name)?.key).toBe('bookings.live.started'));
  it('completed', () => expect(liveNote(m({ x: 'in_progress' }), m({ x: 'completed' }), name)?.key).toBe('bookings.live.completed'));
  it('declined while it was waiting for a pro', () => {
    expect(liveNote(m({ x: 'pending' }), m({ x: 'declined' }), name)?.key).toBe('booking.pro.declined');
    expect(liveNote(m({ x: 'accepted' }), m({ x: 'declined' }), name)?.key).toBe('booking.pro.declined');
  });
  it('assigned', () => expect(liveNote(m({ x: 'unassigned' }), m({ x: 'pending' }), name)?.key).toBe('bookings.live.assigned'));
  it('says nothing for no change, a new row, or an expiry', () => {
    expect(liveNote(m({ x: 'pending' }), m({ x: 'pending' }), name)).toBeNull();
    expect(liveNote(m({}), m({ x: 'pending' }), name)).toBeNull();
    expect(liveNote(m({ x: 'unassigned' }), m({ x: 'expired' }), name)).toBeNull();
  });
});
