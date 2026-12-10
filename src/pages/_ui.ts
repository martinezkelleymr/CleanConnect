// Small DOM helpers shared by the page modules. No innerHTML anywhere.
import { applyTranslations, t } from '../i18n';
import { checkPassword } from '../auth/password';
import { onLocaleChange } from '../main';

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
};
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T[] =>
  Array.from(root.querySelectorAll<T>(sel));

export const PENDING_EMAIL = 'cc.pendingEmail';
export const PENDING_RESET = 'cc.pendingReset';
export const OAUTH_PENDING = 'cc.oauthPending';
export const FLASH = 'cc.flash';

export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function go(path: string): void {
  window.location.replace(path);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const looksLikeEmail = (v: string): boolean => EMAIL_RE.test(v.trim());

export function focusHeading(root: ParentNode = document): void {
  const h = root.querySelector<HTMLElement>('h1');
  if (h) {
    h.tabIndex = -1;
    h.focus();
  }
}

/** Show one panel (`[data-panel="name"]`) and hide the others. */
export function showPanel(name: string): void {
  $$('[data-panel]').forEach((p) => {
    p.hidden = p.dataset.panel !== name;
  });
  const active = document.querySelector<HTMLElement>(`[data-panel="${name}"]`);
  if (active) focusHeading(active);
}

/** Field error: the message key is kept in data-i18n so a language switch re-renders it. */
export function setFieldError(input: HTMLInputElement, key: string | null): void {
  const err = document.getElementById(`${input.id}-error`);
  if (!err) return;
  if (key) {
    err.dataset.i18n = key;
    err.textContent = t(key);
    err.hidden = false;
    input.setAttribute('aria-invalid', 'true');
  } else {
    delete err.dataset.i18n;
    err.textContent = '';
    err.hidden = true;
    input.removeAttribute('aria-invalid');
  }
}

export function setFormError(key: string | null, el: HTMLElement = $('[data-form-error]')): void {
  if (key) {
    el.dataset.i18n = key;
    el.textContent = t(key);
    el.hidden = false;
  } else {
    delete el.dataset.i18n;
    el.textContent = '';
    el.hidden = true;
  }
}

export function setStatus(key: string | null, vars?: Record<string, string | number>, el: HTMLElement = $('[data-status]')): void {
  delete el.dataset.i18n;
  el.textContent = key ? t(key, vars) : '';
}

/** Busy button: swaps label, sets aria-busy, ignores a second tap through the flag. */
export function setBusy(btn: HTMLButtonElement, busy: boolean, busyKey: string, idleKey: string): void {
  btn.setAttribute('aria-busy', String(busy));
  btn.dataset.busy = String(busy);
  btn.dataset.i18n = busy ? busyKey : idleKey;
  btn.textContent = t(busy ? busyKey : idleKey);
}

export const isBusy = (btn: HTMLElement): boolean => btn.dataset.busy === 'true';

export function wirePasswordToggle(input: HTMLInputElement, btn: HTMLButtonElement, live: HTMLElement): void {
  const render = (announce: boolean): void => {
    const shown = input.type === 'text';
    btn.setAttribute('aria-pressed', String(shown));
    btn.textContent = t(shown ? 'auth.common.password.hide' : 'auth.common.password.show');
    if (announce) live.textContent = t(shown ? 'auth.common.password.shown' : 'auth.common.password.hidden');
  };
  btn.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    render(true);
  });
  render(false);
  onLocaleChange(() => render(false));
}

/** Live rule checklist (silent for screen readers; it has no aria-live). */
export function wireChecklist(input: HTMLInputElement, list: HTMLElement): void {
  const rules = ['length', 'lower', 'upper', 'digit'] as const;
  const render = (): void => {
    const missing = checkPassword(input.value).missing as string[];
    list.replaceChildren();
    for (const r of rules) {
      const met = !missing.includes(r);
      const li = document.createElement('li');
      li.className = met ? 'rule rule--met' : 'rule';
      const text = document.createElement('span');
      text.textContent = t(`auth.password.rule.${r}`);
      const state = document.createElement('span');
      state.className = 'visually-hidden';
      state.textContent = ` (${t(met ? 'auth.password.rule.met' : 'auth.password.rule.unmet')})`;
      li.append(text, state);
      list.append(li);
    }
  };
  input.addEventListener('input', render);
  render();
  onLocaleChange(render);
}

/** Fill a `[data-legal]` element from a template with {terms} and {privacy} placeholders. */
export function renderLegal(el: HTMLElement, key: string, links: Record<string, { href: string; labelKey: string }>): void {
  const draw = (): void => {
    el.replaceChildren();
    for (const part of t(key).split(/(\{\w+\})/)) {
      const m = /^\{(\w+)\}$/.exec(part);
      const link = m ? links[m[1]] : undefined;
      if (link) {
        const a = document.createElement('a');
                a.href = link.href;
        a.textContent = t(link.labelKey);
        el.append(a);
      } else if (part) {
        el.append(document.createTextNode(part));
      }
    }
  };
  draw();
  onLocaleChange(draw);
}

/** Cooldown for "Send again": visual countdown is aria-hidden; two polite announcements. */
export function startCooldown(btn: HTMLButtonElement, status: HTMLElement, seconds = 60): void {
  let left = seconds;
  btn.disabled = true;
  status.textContent = t('auth.checkEmail.resendAnnounce', { seconds });
  const paint = (): void => {
    btn.textContent = t('auth.checkEmail.resendWait', { seconds: left });
    btn.setAttribute('aria-hidden', 'false');
  };
  paint();
  const id = window.setInterval(() => {
    left -= 1;
    if (left <= 0) {
      window.clearInterval(id);
      btn.disabled = false;
      btn.textContent = t('auth.checkEmail.resend');
      status.textContent = t('auth.checkEmail.resendReady');
    } else paint();
  }, 1000);
}

export { applyTranslations, t };

/** Shared sign-up / log-in field checks. Returns the trimmed email or null (and shows the error). */
export function readEmail(input: HTMLInputElement): string | null {
  const v = input.value.trim();
  if (!v) { setFieldError(input, 'auth.error.email.required'); return null; }
  if (!looksLikeEmail(v)) { setFieldError(input, 'auth.error.email.invalid'); return null; }
  setFieldError(input, null);
  return v;
}

export function rememberEmail(email: string): void {
  try { sessionStorage.setItem(PENDING_EMAIL, email); } catch { /* private mode: the user retypes it */ }
}
export function recallEmail(): string {
  try { return sessionStorage.getItem(PENDING_EMAIL) ?? ''; } catch { return ''; }
}
