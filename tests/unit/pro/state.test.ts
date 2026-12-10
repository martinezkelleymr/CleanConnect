import { describe, expect, it } from 'vitest';
import {
  accessEnded, availSteps, blockOrderOk, blocksForDay, canOfferSameWeekdays, deriveApplyState, groupJobs, isLateRelease,
  isShortBlock, jobAccess, normalizeUsPhone, notesWindow, pickBanner, reapplyDate, startWindow, type ApplicationRow, type JobRow, type ProStatus,
} from '../../../src/pro/state';

const START = '2026-12-12T15:00:00Z';
const at = (offsetMin: number): Date => new Date(new Date(START).getTime() + offsetMin * 60_000);

describe('start window: 2 hours before to 4 hours after', () => {
  it('edges', () => {
    expect(startWindow(START, at(-121))).toBe('early');
    expect(startWindow(START, at(-120))).toBe('open');
    expect(startWindow(START, at(240))).toBe('open');
    expect(startWindow(START, at(241))).toBe('late');
  });
});

describe('notes window: 2 hours before to 12 hours after; access ends 24 hours after', () => {
  it('edges', () => {
    expect(notesWindow(START, at(-121))).toBe('later');
    expect(notesWindow(START, at(-120))).toBe('open');
    expect(notesWindow(START, at(720))).toBe('open');
    expect(notesWindow(START, at(721))).toBe('ended');
    expect(accessEnded(START, at(1440))).toBe(false);
    expect(accessEnded(START, at(1441))).toBe(true);
  });
  it('jobAccess follows the 8.3 table', () => {
    expect(jobAccess({ status: 'requested', scheduled_at: START }, at(-600))).toBe('hidden');
    expect(jobAccess({ status: 'accepted', scheduled_at: START }, at(-600))).toBe('later');
    expect(jobAccess({ status: 'accepted', scheduled_at: START }, at(-60))).toBe('open');
    expect(jobAccess({ status: 'in_progress', scheduled_at: START }, at(60))).toBe('open');
    expect(jobAccess({ status: 'in_progress', scheduled_at: START }, at(900))).toBe('later');
    expect(jobAccess({ status: 'in_progress', scheduled_at: START }, at(1500))).toBe('ended');
    expect(jobAccess({ status: 'completed', scheduled_at: START }, at(-1000))).toBe('ended');
  });
  it('a hand-back under 24 hours is late', () => {
    expect(isLateRelease(START, at(-1439))).toBe(true);
    expect(isLateRelease(START, at(-1441))).toBe(false);
  });
});

const job = (o: Partial<JobRow>): JobRow => ({
  booking_id: 'j', status: 'requested', service: 'standard', addons: [], scheduled_at: START, zip: '33139', county: 'miami_dade',
  beds: 2, baths: 2, property_kind: 'home', earnings_cents: 8000, pro_assigned_at: null, ...o,
});

describe('groupJobs', () => {
  const now = at(-60 * 48);
  it('puts each job in its group, soonest first; a past-dated requested job is "past"', () => {
    const g = groupJobs([
      job({ booking_id: 'a', status: 'requested', scheduled_at: '2026-12-14T10:00:00Z' }),
      job({ booking_id: 'b', status: 'requested', scheduled_at: '2026-12-13T10:00:00Z' }),
      job({ booking_id: 'c', status: 'accepted' }),
      job({ booking_id: 'd', status: 'in_progress' }),
      job({ booking_id: 'e', status: 'completed' }),
      job({ booking_id: 'f', status: 'requested', scheduled_at: '2026-12-09T10:00:00Z' }),
      job({ booking_id: 'g', status: 'cancelled' }),
    ], now);
    expect(g.pending.map((j) => j.booking_id)).toEqual(['b', 'a']);
    expect(g.upcoming.map((j) => j.booking_id)).toEqual(['c']);
    expect(g.active.map((j) => j.booking_id)).toEqual(['d']);
    expect(g.past.map((j) => j.booking_id).sort()).toEqual(['e', 'f', 'g']);
  });
});

const status = (o: Partial<ProStatus> = {}): ProStatus => ({
  role: 'pro', application_status: 'approved', active: true, background_check_status: 'passed', payout_status: 'enabled',
  accepting_jobs: true, has_availability: true, payments_enabled: false, ...o,
});

describe('pickBanner: one banner, first that applies', () => {
  it('priority order', () => {
    expect(pickBanner(status({ background_check_status: 'pending', has_availability: false, accepting_jobs: false }))).toBe('check');
    expect(pickBanner(status({ has_availability: false, accepting_jobs: false }))).toBe('hours');
    expect(pickBanner(status({ payments_enabled: true, payout_status: 'pending', accepting_jobs: false }))).toBe('payout');
    expect(pickBanner(status({ accepting_jobs: false }))).toBe('paused');
    expect(pickBanner(status())).toBe('live');
  });
  it('the payout banner never shows while payments are off (D11)', () => {
    expect(pickBanner(status({ payments_enabled: false, payout_status: 'pending' }))).toBe('live');
  });
});

describe('availability rules', () => {
  const rows = [{ id: '1', weekday: 6, start_min: 540, end_min: 720 }, { id: '2', weekday: 6, start_min: 480, end_min: 500 }];
  it('steps are every 15 minutes from 5:00 AM to 11:00 PM', () => {
    const s = availSteps();
    expect(s[0]).toBe(300);
    expect(s.at(-1)).toBe(1380);
    expect(s.every((m) => m % 15 === 0)).toBe(true);
    expect(s).toHaveLength(73);
  });
  it('blocksForDay sorts by start', () => expect(blocksForDay(rows, 6).map((r) => r.id)).toEqual(['2', '1']));
  it('same hours Monday to Friday only while all five weekdays are empty', () => {
    expect(canOfferSameWeekdays([], 1)).toBe(true);
    expect(canOfferSameWeekdays([], 5)).toBe(true);
    expect(canOfferSameWeekdays([], 6)).toBe(false);
    expect(canOfferSameWeekdays([], 7)).toBe(false);
    expect(canOfferSameWeekdays(rows, 1)).toBe(true); // weekend hours do not count
    expect(canOfferSameWeekdays([{ id: 'x', weekday: 3, start_min: 540, end_min: 600 }], 1)).toBe(false);
  });
  it('order and short-block checks', () => {
    expect(blockOrderOk(540, 540)).toBe(false);
    expect(blockOrderOk(600, 540)).toBe(false);
    expect(blockOrderOk(540, 541)).toBe(true);
    expect(isShortBlock(540, 719)).toBe(true);
    expect(isShortBlock(540, 720)).toBe(false);
  });
});

describe('normalizeUsPhone', () => {
  it('accepts spaces, dashes, parentheses, dots and a leading 1 or +1', () => {
    for (const v of ['305 555 0142', '(305) 555-0142', '305-555-0142', '305.555.0142', '+1 305 555 0142', '1-305-555-0142', '13055550142']) {
      expect(normalizeUsPhone(v)).toBe('+13055550142');
    }
  });
  it('refuses what the database check would refuse', () => {
    for (const v of ['', '555-0142', '105 555 0142', '305 155 0142x', '+44 20 7946 0958', '30555501420', 'abc']) {
      // 105... starts with 1: area code must start 2-9 after dropping a leading 1 (10 digits left is 05555...)
      expect(normalizeUsPhone(v), v).toBeNull();
    }
  });
});

describe('application state', () => {
  const NOW = new Date('2026-12-10T12:00:00Z');
  const app = (o: Partial<ApplicationRow>): ApplicationRow => ({ id: 'a1', status: 'submitted', reviewed_at: null, created_at: '2026-12-01T00:00:00Z', ...o });
  it('signed out, blocked, approved by role', () => {
    expect(deriveApplyState({ signedIn: false, role: null, latest: null }, NOW).kind).toBe('signedout');
    expect(deriveApplyState({ signedIn: true, role: 'host', latest: null }, NOW).kind).toBe('blocked');
    expect(deriveApplyState({ signedIn: true, role: 'super_admin', latest: null }, NOW).kind).toBe('blocked');
    expect(deriveApplyState({ signedIn: true, role: 'pro', latest: app({ status: 'approved' }) }, NOW).kind).toBe('approved');
  });
  it('form when there is no application; pending when submitted', () => {
    expect(deriveApplyState({ signedIn: true, role: 'user', latest: null }, NOW).kind).toBe('form');
    expect(deriveApplyState({ signedIn: true, role: 'user', latest: app({}) }, NOW)).toEqual({ kind: 'pending', id: 'a1' });
  });
  it('rejected shows the date reviewed_at + 30 days, then allows reapplying', () => {
    const reviewed = '2026-11-20T12:00:00Z';
    const s = deriveApplyState({ signedIn: true, role: 'user', latest: app({ status: 'rejected', reviewed_at: reviewed }) }, NOW);
    expect(s.kind).toBe('rejected');
    expect(s.kind === 'rejected' && s.until.toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect(reapplyDate(reviewed).toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect(deriveApplyState({ signedIn: true, role: 'user', latest: app({ status: 'rejected', reviewed_at: reviewed }) }, new Date('2026-12-20T12:00:00Z')).kind).toBe('reapply');
    expect(deriveApplyState({ signedIn: true, role: 'user', latest: app({ status: 'rejected', reviewed_at: '2026-10-01T00:00:00Z' }) }, NOW).kind).toBe('reapply');
  });
});
