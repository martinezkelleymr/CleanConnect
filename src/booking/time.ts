// Time-of-day helpers for the 15-minute start list and the hours editor. Pure apart from Intl.
import { getLocale } from '../i18n';

const intlLocale = (): string => (getLocale() === 'es' ? 'es-US' : 'en-US');

/** "HH:MM" start times every 15 minutes, 8:00 to 16:00 inclusive (the RPC refuses any other minute). */
export function startTimes(fromHour = 8, toHour = 16, stepMin = 15): string[] {
  const out: string[] = [];
  for (let m = fromHour * 60; m <= toHour * 60; m += stepMin) out.push(minutesToHHMM(m));
  return out;
}

export const minutesToHHMM = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** A wall-clock minute of the day ("9:00 AM"). The date part is irrelevant, so UTC is used to avoid any zone shift. */
export function minuteLabel(minutes: number): string {
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
    .format(new Date(Date.UTC(2000, 0, 1, Math.floor(minutes / 60) % 24, minutes % 60)));
}

export const hhmmToMinutes = (v: string): number => {
  const m = /^(\d{2}):(\d{2})$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

export const isMorning = (minutes: number): boolean => minutes < 12 * 60;

/** Weekday name for an ISO weekday (1 = Monday), in the page language. */
export function weekdayName(isoDay: number, style: 'long' | 'short' = 'long'): string {
  // 2024-01-01 is a Monday.
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: 'UTC', weekday: style }).format(new Date(Date.UTC(2024, 0, isoDay)));
}

/** Joins names with Intl.ListFormat in the page language (never a hard-coded comma). */
export function listJoin(items: string[]): string {
  const lf = (Intl as unknown as { ListFormat?: new (l: string, o: object) => { format(i: string[]): string } }).ListFormat;
  return lf ? new lf(intlLocale(), { style: 'long', type: 'conjunction' }).format(items) : items.join(', ');
}

export function longDate(d: Date): string {
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: 'America/New_York', dateStyle: 'long' }).format(d);
}
