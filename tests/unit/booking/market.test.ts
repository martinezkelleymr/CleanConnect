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
