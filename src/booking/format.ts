// Formatting and time helpers for booking pages. All times are South Florida time (America/New_York).
import { getLocale } from '../i18n';

export const SERVICE_TZ = 'America/New_York';

const intlLocale = (): string => (getLocale() === 'es' ? 'es-US' : 'en-US');

export function money(cents: number): string {
  return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: 'USD' }).format(cents / 100);
}

export function when(iso: string): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    timeZone: SERVICE_TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}

/** Offset of America/New_York from UTC, in minutes, at the given instant (e.g. -300 or -240). */
function tzOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SERVICE_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** "2026-12-20" + "09:00" read as South Florida wall-clock time, returned as an instant. Null if malformed. */
export function wallClockToInstant(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const guess = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  // Two passes handle the daylight-saving edge.
  let instant = guess - tzOffsetMinutes(new Date(guess)) * 60000;
  instant = guess - tzOffsetMinutes(new Date(instant)) * 60000;
  const out = new Date(instant);
  return Number.isNaN(out.getTime()) ? null : out;
}

/** Today's date in South Florida as YYYY-MM-DD, plus `days`. */
export function localDate(days = 0): string {
  const now = new Date(Date.now() + days * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: SERVICE_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** ZIP codes in Miami-Dade, Broward and Palm Beach start with 330-334. */
export const isServiceZip = (zip: string): boolean => /^33[0-4]\d{2}$/.test(zip.trim());
