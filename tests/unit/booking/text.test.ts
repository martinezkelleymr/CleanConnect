import { describe, expect, it } from 'vitest';
import { cleanName, isUuid } from '../../../src/booking/text';
import { listJoin, minuteLabel, startTimes, weekdayName } from '../../../src/booking/time';

// Code points, never typed as literals: the source stays free of invisible characters.
const u = (...cp: number[]): string => String.fromCodePoint(...cp);

describe('cleanName (W4-5)', () => {
  it('keeps an ordinary name, including accents and non-Latin scripts', () => {
    expect(cleanName('Ana R.')).toBe('Ana R.');
    expect(cleanName('Jos' + u(0xe9) + ' Mar' + u(0xed) + 'a')).toBe('Jos' + u(0xe9) + ' Mar' + u(0xed) + 'a');
    expect(cleanName(u(0x41c, 0x438, 0x445, 0x430))).toBe(u(0x41c, 0x438, 0x445, 0x430));
  });
  it('strips bidi overrides and isolates', () => {
    expect(cleanName(u(0x202e) + 'evil' + u(0x202c) + ' name')).toBe('evil name');
    expect(cleanName('a' + u(0x2066) + 'b' + u(0x2069) + 'c' + u(0x200e) + 'd' + u(0x200f) + 'e' + u(0x61c) + 'f')).toBe('abcdef');
  });
  it('strips zero-width, BOM and line separators', () => {
    expect(cleanName('A' + u(0x200b) + 'n' + u(0x200d) + 'a' + u(0xfeff))).toBe('Ana');
    expect(cleanName('A' + u(0x2028) + 'B' + u(0x2029) + 'C')).toBe('ABC');
  });
  it('turns control characters and newlines into one space', () => {
    expect(cleanName('Ana' + u(0, 7, 10) + 'R.' + u(9))).toBe('Ana R.');
    expect(cleanName('Ana' + u(0x85) + 'R.' + u(0x7f))).toBe('Ana R.');
  });
  it('caps the length and tolerates non-strings', () => {
    expect(cleanName('x'.repeat(200), 10)).toHaveLength(10);
    expect(cleanName(null)).toBe('');
    expect(cleanName(42)).toBe('');
  });
  it('does not turn markup into anything: it stays literal text for textContent', () => {
    expect(cleanName('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('isUuid', () => {
  it('accepts v4 ids and refuses junk', () => {
    expect(isUuid('00000000-0000-4000-8000-0000000000b1')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid("00000000-0000-4000-8000-0000000000b1' or '1'='1")).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});

describe('time helpers', () => {
  it('start times: every 15 minutes, 8:00 to 16:00, 33 entries', () => {
    const s = startTimes();
    expect(s).toHaveLength(33);
    expect(s[0]).toBe('08:00');
    expect(s[1]).toBe('08:15');
    expect(s.at(-1)).toBe('16:00');
    expect(s.every((v) => /^\d{2}:(00|15|30|45)$/.test(v))).toBe(true);
  });
  it('labels minutes of the day', () => {
    expect(minuteLabel(9 * 60)).toMatch(/9:00\s?AM/);
    expect(minuteLabel(17 * 60 + 15)).toMatch(/5:15\s?PM/);
  });
  it('names ISO weekdays, Monday first', () => {
    expect(weekdayName(1)).toBe('Monday');
    expect(weekdayName(7)).toBe('Sunday');
  });
  it('joins a list with Intl.ListFormat', () => {
    expect(listJoin(['English', 'Spanish', 'French'])).toBe('English, Spanish, and French');
    expect(listJoin(['English'])).toBe('English');
  });
});
