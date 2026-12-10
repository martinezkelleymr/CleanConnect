// Text safety for names that other people typed (public names, customer first names). Pure.

// Bidi controls and isolates, zero-width and invisible format characters, line and paragraph separators.
const INVISIBLE = /[؜᠎​-‏ -‮⁠-⁯﻿￹-￻]/g;
// C0 and C1 control characters, DEL.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;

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
