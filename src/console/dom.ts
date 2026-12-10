// DOM helpers for the Agent Console. Trusted Types is 'none' on /console/: every string reaches the page through
// textContent or setAttribute, never innerHTML, insertAdjacentHTML, outerHTML or document.write.

type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;

/**
 * Builds an element. Strings in `children` become text nodes; attributes are set with setAttribute (a `false`,
 * `null` or `undefined` value leaves the attribute out, `true` sets it empty). Event handlers are added by the caller.
 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (/^on/i.test(name)) throw new Error('el(): use addEventListener'); // no inline handlers, ever
    node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

/** Moves focus to a state's heading (tabindex=-1), the pattern used by the auth screens. */
export function focusHeading(h: HTMLElement | null): void {
  if (!h) return;
  if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
  h.focus({ preventScroll: false });
}

let uid = 0;
/** A unique id for label/aria wiring. */
export const nextId = (prefix: string): string => `${prefix}-${++uid}`;

/** aria-disabled (keeps the control focusable and its reason readable) plus aria-describedby to the reason. */
export function setDisabled(button: HTMLButtonElement, reasonId: string | null): void {
  if (reasonId) {
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-describedby', reasonId);
  } else {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-describedby');
  }
}

export const isDisabled = (b: HTMLElement): boolean => b.getAttribute('aria-disabled') === 'true' || (b as HTMLButtonElement).disabled === true;

/** Only an https://github.com/ URL from server data becomes a link. */
export function safeGitHubUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port) return null;
    return u.href;
  } catch {
    return null;
  }
}
