import { describe, it, expect } from 'vitest';
import { isServiceZip, wallClockToInstant } from '../../../src/booking/format';
import { mapBookingError } from '../../../src/booking/api';

describe('wallClockToInstant (America/New_York)', () => {
  it('winter time is UTC-5', () => {
    expect(wallClockToInstant('2027-01-15', '09:00')?.toISOString()).toBe('2027-01-15T14:00:00.000Z');
  });
  it('summer time is UTC-4', () => {
    expect(wallClockToInstant('2027-07-15', '09:00')?.toISOString()).toBe('2027-07-15T13:00:00.000Z');
  });
  it('the day after the spring change', () => {
    expect(wallClockToInstant('2027-03-15', '08:30')?.toISOString()).toBe('2027-03-15T12:30:00.000Z');
  });
  it('rejects malformed input', () => {
    expect(wallClockToInstant('2027-1-5', '09:00')).toBeNull();
    expect(wallClockToInstant('2027-01-15', '9am')).toBeNull();
  });
});

describe('isServiceZip', () => {
  it('accepts Miami-Dade, Broward and Palm Beach prefixes', () => {
    for (const z of ['33101', '33301', '33401', '33432', '33480']) expect(isServiceZip(z)).toBe(true);
  });
  it('refuses other areas and bad input', () => {
    for (const z of ['32801', '10001', '3310', 'abcde', '335011']) expect(isServiceZip(z)).toBe(false);
  });
});

describe('mapBookingError', () => {
  it('maps the stable RPC words', () => {
    expect(mapBookingError({ message: 'open_booking_limit', code: 'P0001' })).toBe('book.error.openLimitMax');
    expect(mapBookingError({ message: 'slot_unavailable', code: 'P0001' })).toBe('book.error.slot');
    expect(mapBookingError({ message: 'fee_applies', code: 'P0001' })).toBe('bookings.error.feeApplies');
    expect(mapBookingError({ message: 'invalid_transition', code: '55000' })).toBe('bookings.error.cannotCancel');
    expect(mapBookingError({ message: 'not_authenticated', code: '28000' })).toBe('auth.error.sessionEnded');
    expect(mapBookingError({ message: 'invalid_input', code: '22023' })).toBe('book.error.invalid');
    expect(mapBookingError({ message: 'TypeError: Failed to fetch' })).toBe('book.error.network');
    expect(mapBookingError(null)).toBe('book.error.generic');
  });
});
