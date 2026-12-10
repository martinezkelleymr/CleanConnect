// Where to go after sign-in. Kept in sessionStorage only: never in the URL, never in redirectTo (spec §1).
const KEY = 'cc.next';
const MAX_LENGTH = 2048;

/** Same-origin path guard: one leading "/", no "//", no backslash, no control characters, resolves on this origin. */
export function isSafeNext(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_LENGTH) return false;
  if (path[0] !== '/') return false; // rejects absolute URLs, javascript:, relative paths
  if (path[1] === '/' || path[1] === '\\') return false; // //evil and /\evil
  // Browsers drop tabs and newlines inside URLs ("/\t/evil" becomes "//evil"); a backslash may act as "/".
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(path)) return false;
  try {
    return new URL(path, 'http://same-origin.invalid').origin === 'http://same-origin.invalid';
  } catch {
    return false;
  }
}

export function saveNext(path: string): void {
  try {
    if (isSafeNext(path)) sessionStorage.setItem(KEY, path);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage can be unavailable (private mode): the default '/' is used */
  }
}

/** Returns the stored path if it is still safe, clears it, and defaults to '/'. */
export function takeNext(): string {
  let value: string | null = null;
  try {
    value = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return isSafeNext(value) ? value : '/';
}
