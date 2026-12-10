// Behavior of the shared site header and footer (markup is static HTML on every page).
// Lives in src/pages/ so the sign-in pages and the console may import it (scripts/check-module-graph.mjs).
// No innerHTML: every string goes through textContent.
import { t } from '../i18n';
import { isAuthConfigured } from '../auth/config';

type OnLocaleChange = (cb: () => void) => void;

const SUPPORT_EMAIL = 'support@cleanconnect.com';
const AGENTS_ATTR = 'data-agents-link';

/** Supabase keeps its session in localStorage under sb-<ref>-auth-token. No such key: nobody is signed in. */
function maybeSignedIn(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && /^sb-.+-auth-token$/.test(k)) return true;
    }
  } catch {
    /* storage blocked: treat as signed out */
  }
  return false;
}

// ---------- Menu button ----------

function wireMenu(header: HTMLElement, onLocale: OnLocaleChange): void {
  const btn = header.querySelector<HTMLButtonElement>('.nav-toggle');
  const panel = header.querySelector<HTMLElement>('#nav-panel');
  if (!btn || !panel) return;
  btn.hidden = false;
  btn.setAttribute('aria-controls', 'nav-panel');
  btn.setAttribute('aria-expanded', 'false');
  const isOpen = (): boolean => btn.getAttribute('aria-expanded') === 'true';
  const paint = (): void => {
    const key = isOpen() ? 'nav.menu.close' : 'nav.menu.open';
    btn.dataset.i18n = key;
    btn.textContent = t(key);
  };
  const set = (open: boolean): void => {
    btn.setAttribute('aria-expanded', String(open));
    paint();
  };
  btn.addEventListener('click', () => set(!isOpen()));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    set(false);
    btn.focus();
  });
  paint();
  onLocale(paint);
}

// ---------- --cc-header-h ----------

/**
 * Keeps --cc-header-h equal to the header bar. The bar is measured WITHOUT the open menu panel: the panel's own
 * max-height is derived from this variable, so counting it would make the panel resize itself in a loop.
 * The variable is cleared before measuring because the header uses it as its min-height.
 */
function trackHeaderHeight(header: HTMLElement): void {
  if (typeof ResizeObserver === 'undefined') return;
  const root = document.documentElement;
  const panel = header.querySelector<HTMLElement>('#nav-panel');
  const measure = (): void => {
    root.style.removeProperty('--cc-header-h');
    const box = header.getBoundingClientRect();
    let h = box.height;
    if (panel && getComputedStyle(panel).display !== 'contents') {
      // Collapsed layout: the panel is a full-width row under the bar.
      const p = panel.getBoundingClientRect();
      if (p.height > 0) {
        const style = getComputedStyle(header);
        h = p.top - box.top - (parseFloat(style.rowGap) || 0);
        h += parseFloat(style.paddingBottom) || 0;
      }
    }
    if (h > 0) root.style.setProperty('--cc-header-h', `${Math.ceil(h)}px`);
  };
  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  }).observe(header);
  measure();
}

// ---------- Current page ----------

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => (p.endsWith('/') ? p : `${p}/`);
  return norm(a) === norm(b);
}

export function markCurrentPage(nav: ParentNode, pathname: string = window.location.pathname): void {
  nav.querySelectorAll<HTMLAnchorElement>('.site-nav a').forEach((a) => {
    const href = a.getAttribute('href') ?? '';
    const here = href.startsWith('/') && href !== '/' && (samePath(pathname, href) || pathname.startsWith(href.endsWith('/') ? href : `${href}/`));
    if (here) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// ---------- Auth slot and the Agents link ----------

function setAuthLink(slot: HTMLElement, signedIn: boolean): void {
  const link = slot.querySelector<HTMLAnchorElement>('a');
  if (!link) return;
  link.href = signedIn ? '/account/' : '/auth/login/';
  link.dataset.i18n = signedIn ? 'nav.account' : 'nav.login';
  link.textContent = t(link.dataset.i18n);
}

function setAgentsLink(header: HTMLElement, show: boolean): void {
  const list = header.querySelector<HTMLElement>('.site-nav ul');
  if (!list) return;
  const existing = list.querySelector(`[${AGENTS_ATTR}]`);
  if (!show) {
    existing?.closest('li')?.remove();
    return;
  }
  if (existing) return;
  const li = document.createElement('li');
  const a = document.createElement('a');
  a.href = '/console/';
  a.setAttribute(AGENTS_ATTR, '');
  a.dataset.i18n = 'nav.agents';
  a.textContent = t('nav.agents');
  li.append(a);
  list.append(li);
  markCurrentPage(header);
}

/**
 * Signed out is the default render. Only when a stored session exists do we load the session code, mark the slot busy
 * (so the row does not jump), and then show "Your account" and, for super_admin only, the Agents link.
 * The link is cosmetic: the server decides who can use the console.
 */
async function wireAuthSlot(header: HTMLElement): Promise<void> {
  const slot = header.querySelector<HTMLElement>('.header-auth');
  if (!slot || !isAuthConfigured() || !maybeSignedIn()) return;
  slot.setAttribute('aria-busy', 'true');
  let run = 0;
  try {
    const [{ getSessionUser, onAuthChange }, { getProfile }] = await Promise.all([
      import('../auth/flows'),
      import('../auth/profile'),
    ]);
    const apply = async (): Promise<void> => {
      const mine = ++run;
      const user = await getSessionUser();
      if (mine !== run) return;
      setAuthLink(slot, user !== null);
      if (!user) {
        setAgentsLink(header, false);
        return;
      }
      const profile = await getProfile();
      if (mine !== run) return;
      setAgentsLink(header, profile?.role === 'super_admin');
    };
    await apply();
    onAuthChange(() => {
      void apply().catch(() => undefined);
    });
  } catch {
    /* session check failed or offline: keep "Log in", never an error in the header */
  } finally {
    slot.removeAttribute('aria-busy');
  }
}

// ---------- Text that needs a value or a link ----------

/** [data-step-n="2"] gets the hidden "Step 2: " text. */
function renderStepLabels(): void {
  document.querySelectorAll<HTMLElement>('[data-step-n]').forEach((el) => {
    el.textContent = `${t('how.step.label', { n: el.dataset.stepN ?? '' })}: `;
  });
}

/** [data-mailto-i18n="key"]: the catalog sentence, with the support address turned into a mailto link. */
function renderMailtoText(): void {
  document.querySelectorAll<HTMLElement>('[data-mailto-i18n]').forEach((el) => {
    const text = t(el.dataset.mailtoI18n ?? '');
    const at = text.indexOf(SUPPORT_EMAIL);
    el.replaceChildren();
    if (at < 0) {
      el.textContent = text;
      return;
    }
    const a = document.createElement('a');
    a.href = `mailto:${SUPPORT_EMAIL}`;
    a.textContent = SUPPORT_EMAIL;
    el.append(document.createTextNode(text.slice(0, at)), a, document.createTextNode(text.slice(at + SUPPORT_EMAIL.length)));
  });
}

/** Called once from src/main.ts after the first translation pass. `onLocale` registers a language-change callback. */
export function initShell(onLocale: OnLocaleChange): void {
  const header = document.querySelector<HTMLElement>('.site-header');
  if (header) {
    wireMenu(header, onLocale);
    trackHeaderHeight(header);
    markCurrentPage(header);
    void wireAuthSlot(header);
  }
  renderStepLabels();
  renderMailtoText();
  onLocale(() => {
    renderStepLabels();
    renderMailtoText();
  });
}
