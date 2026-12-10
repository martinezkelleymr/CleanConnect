import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('../../../src/auth/client', () => ({ getSupabase: () => ({ rpc }) }));
import { assignPro } from '../../../src/booking/market';

beforeEach(() => rpc.mockReset());

describe('assignPro: refusals arrive as data', () => {
  it('assigned is success', async () => {
    rpc.mockResolvedValue({ data: 'assigned', error: null });
    expect(await assignPro('b', 'p')).toEqual({ ok: true, data: 'assigned' });
  });
  it.each([
    ['pro_unavailable', 'bookings.error.proUnavailable'],
    ['assignment_limit', 'bookings.error.assignmentLimit'],
    ['invalid_transition', 'bookings.error.changed'],
    ['not_found', 'bookings.error.changed'],
  ])('%s becomes a failure with its word', async (word, key) => {
    rpc.mockResolvedValue({ data: word, error: null });
    expect(await assignPro('b', 'p')).toMatchObject({ ok: false, word, messageKey: key });
  });
  it('invalid_input is a failure too', async () => {
    rpc.mockResolvedValue({ data: 'invalid_input', error: null });
    expect(await assignPro('b', 'p')).toMatchObject({ ok: false, word: 'invalid_input' });
  });
  it('a raised rate_limited still maps', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'rate_limited', code: 'P0001' } });
    expect(await assignPro('b', 'p')).toMatchObject({ ok: false, word: 'rate_limited', messageKey: 'book.error.rateLimited' });
  });
});

import { unassignPro } from '../../../src/booking/market';

describe('unassignPro (same contract as assignPro)', () => {
  it('unassigned is success, and it calls the RPC with the booking id', async () => {
    rpc.mockResolvedValue({ data: 'unassigned', error: null });
    expect(await unassignPro('b1')).toEqual({ ok: true, data: 'unassigned' });
    expect(rpc).toHaveBeenCalledWith('unassign_pro', { p_booking_id: 'b1' });
  });
  it.each(['not_found', 'invalid_transition', 'invalid_input'])('refusal %s arrives as data and becomes a failure', async (word) => {
    rpc.mockResolvedValue({ data: word, error: null });
    expect(await unassignPro('b1')).toMatchObject({ ok: false, word });
  });
  it('a raised rate_limited maps to the rate-limit wording', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'rate_limited', code: 'P0001' } });
    expect(await unassignPro('b1')).toMatchObject({ ok: false, word: 'rate_limited', messageKey: 'book.error.rateLimited' });
  });
});
