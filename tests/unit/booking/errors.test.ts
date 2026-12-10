import { describe, expect, it } from 'vitest';
import { errorWord, messageKeyFor, openRequestCap, RATE_LIMITED_KEY } from '../../../src/booking/errors';
import { mapBookingError } from '../../../src/booking/api';

describe('errorWord: the word wins over the code and the status (ADR 0003 12.3)', () => {
  it('finds each word in the message', () => {
    for (const w of ['pro_unavailable', 'outside_job_window', 'reapply_too_soon', 'open_booking_limit', 'rate_limited', 'invalid_transition', 'payment_required', 'not_found', 'forbidden', 'slot_unavailable']) {
      expect(errorWord({ message: w, code: 'P0001' })).toBe(w);
    }
  });
  it('finds the word in details when the message is the generic invalid_input', () => {
    expect(errorWord({ message: 'invalid_input', details: 'availability_overlap', code: '22023' })).toBe('availability_overlap');
    expect(errorWord({ message: 'invalid_input', details: 'availability_limit', code: '22023' })).toBe('availability_limit');
    expect(errorWord({ message: 'invalid_input', details: 'service_zips', code: '22023' })).toBe('service_zips');
    expect(errorWord({ message: 'invalid_input', code: '22023' })).toBe('invalid_input');
  });
  it('reapply_too_soon shares 42501 with forbidden but is the word that wins', () => {
    expect(errorWord({ message: 'reapply_too_soon', code: '42501', status: 403 })).toBe('reapply_too_soon');
    expect(errorWord({ message: 'permission denied for table x', code: '42501' })).toBe('forbidden');
  });
  it('a word hidden in the hint is found too', () => {
    expect(errorWord({ message: 'oops', hint: 'rate_limited' })).toBe('rate_limited');
  });
  it('does not match a word inside a longer identifier', () => {
    expect(errorWord({ message: 'my_not_found_thing' })).toBe('unknown');
    expect(errorWord({ message: 'pro_unavailable_x' })).toBe('unknown');
  });
  it('falls back to the code, then the status', () => {
    expect(errorWord({ message: '', code: '28000' })).toBe('not_authenticated');
    expect(errorWord({ message: 'JWT expired', code: 'PGRST301' })).toBe('not_authenticated');
    expect(errorWord({ message: 'x', status: 401 })).toBe('not_authenticated');
    expect(errorWord({ message: 'x', code: 'P0002' })).toBe('not_found');
    expect(errorWord({ message: 'x', code: '55000' })).toBe('invalid_transition');
    expect(errorWord({ message: 'x', code: '23505' })).toBe('duplicate');
    expect(errorWord({ message: 'x', status: 429 })).toBe('rate_limited');
    expect(errorWord({ message: 'x', code: '23514' })).toBe('invalid_input');
  });
  it('recognises a network failure and nothing else as one', () => {
    expect(errorWord({ message: 'TypeError: Failed to fetch' })).toBe('network');
    expect(errorWord({ message: 'Load failed', name: 'TypeError' })).toBe('network');
    expect(errorWord({ message: 'boom', code: 'XX000' })).toBe('unknown');
    expect(errorWord(null)).toBe('unknown');
    expect(errorWord('text')).toBe('unknown');
  });
});

describe('messageKeyFor', () => {
  it('maps every word of the spec table (pro-flows section 2)', () => {
    expect(messageKeyFor('assign', 'pro_unavailable')).toBe('bookings.error.proUnavailable');
    expect(messageKeyFor('book', 'pro_unavailable')).toBe('bookings.error.proUnavailable');
    expect(messageKeyFor('assign', 'invalid_transition')).toBe('bookings.error.changed');
    expect(messageKeyFor('job', 'invalid_transition')).toBe('pro.err.changed');
    expect(messageKeyFor('job', 'not_found')).toBe('pro.err.gone');
    expect(messageKeyFor('job', 'forbidden')).toBe('pro.err.forbidden');
    expect(messageKeyFor('job', 'payment_required')).toBe('pro.err.payment');
    expect(messageKeyFor('job', 'outside_job_window')).toBe('pro.err.window');
    expect(messageKeyFor('book', 'open_booking_limit')).toBe('book.error.openLimitMax');
    expect(messageKeyFor('hours', 'availability_overlap')).toBe('avail.error.overlap');
    expect(messageKeyFor('hours', 'availability_limit')).toBe('avail.error.limit');
    expect(messageKeyFor('profile', 'service_zips')).toBe('pro.profile.error.zip');
    expect(messageKeyFor('apply', 'reapply_too_soon')).toBe('apply.error.reapply');
    expect(messageKeyFor('apply', 'duplicate')).toBe('apply.error.duplicate');
  });
  it('shares not_authenticated and rate_limited across contexts', () => {
    for (const c of ['book', 'assign', 'job', 'hours', 'profile', 'apply', 'status', 'generic'] as const) {
      expect(messageKeyFor(c, 'not_authenticated')).toBe('auth.error.sessionEnded');
      expect(messageKeyFor(c, 'rate_limited')).toBe(RATE_LIMITED_KEY);
    }
  });
  it('uses the page offline string for a network failure', () => {
    expect(messageKeyFor('job', 'network')).toBe('pro.err.offline');
    expect(messageKeyFor('apply', 'network')).toBe('apply.error.offline');
    expect(messageKeyFor('book', 'network')).toBe('book.error.network');
  });
  it('has a default for an unknown word', () => {
    expect(messageKeyFor('hours', 'unknown')).toBe('avail.error.save');
    expect(messageKeyFor('apply', 'unknown')).toBe('apply.error.generic');
  });
});

describe('the cap and the legacy mapper', () => {
  it('is 3 with payments on and 10 with payments off', () => {
    expect(openRequestCap(true)).toBe(3);
    expect(openRequestCap(false)).toBe(10);
  });
  it('mapBookingError uses the {max} wording', () => {
    expect(mapBookingError({ message: 'open_booking_limit', code: 'P0001' })).toBe('book.error.openLimitMax');
  });
});

describe('Rowan additions', () => {
  it('assignment_limit points to Any available pro', () => {
    expect(errorWord({ message: 'assignment_limit', code: 'P0001' })).toBe('assignment_limit');
    expect(messageKeyFor('assign', 'assignment_limit')).toBe('bookings.error.assignmentLimit');
    expect(messageKeyFor('job', 'pro_unavailable')).toBe('pro.error.acceptUnavailable');
  });
  it('the reserved public name comes back as invalid_input on the profile name field', () => {
    expect(messageKeyFor('profile', 'invalid_input')).toBe('pro.error.publicNameReserved');
  });
});
