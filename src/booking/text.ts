// Text safety for names that other people typed (public names, customer first names). Pure.

// Bidi controls and isolates, zero-width and invisible format characters, line and paragraph separators.
// Built from code points (not typed as literals) so the source never contains an invisible character.
const INVISIBLE_RANGES: Array<[number, number]> = [
  [0x061c, 0x061c], [0x180e, 0x180e], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb],
];
const CONTROL_RANGES: Array<[number, number]> = [[0x00, 0x1f], [0x7f, 0x9f]]; // C0, DEL, C1
const toClass = (ranges: Array<[number, number]>): RegExp =>
  new RegExp(`[${ranges.map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join('')}]`, 'g');
const INVISIBLE = toClass(INVISIBLE_RANGES);
const CONTROL = toClass(CONTROL_RANGES);

/**
 * W4-5: a name shown to another user. Strips bidi and control characters (a right-to-left override could reorder the
 * text around it), collapses whitespace and caps the length. The caller still renders it with textContent only.
 */
export function cleanName(raw: unknown, max = 80): string {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFC').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
