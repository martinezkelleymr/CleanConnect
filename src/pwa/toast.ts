// One small container for PWA messages. No innerHTML: every string goes through textContent.
export interface ToastAction {
  label: string;
  primary?: boolean;
  onClick: () => void;
}

export interface ToastOptions {
  id: string;
  role: 'status' | 'region';
  title: string;
  body: string;
  /** Accessible name when role is "region". */
  label?: string;
  actions: ToastAction[];
}

function root(): HTMLElement {
  let el = document.getElementById('pwa-toasts');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pwa-toasts';
    el.className = 'pwa-toasts';
    document.body.append(el);
  }
  return el;
}

export function removeToast(id: string): void {
  document.getElementById(id)?.remove();
}

export function showToast(o: ToastOptions): HTMLElement {
  removeToast(o.id);
  const box = document.createElement('section');
  box.id = o.id;
  box.className = 'pwa-toast';
  if (o.role === 'status') box.setAttribute('role', 'status');
  else box.setAttribute('aria-label', o.label ?? o.title);

  const title = document.createElement('p');
  title.className = 'pwa-toast__title';
  title.textContent = o.title;
  const body = document.createElement('p');
  body.className = 'pwa-toast__body';
  body.textContent = o.body;
  const row = document.createElement('div');
  row.className = 'cluster';
  for (const a of o.actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = a.primary ? 'btn btn--primary' : 'btn btn--secondary';
    b.textContent = a.label;
    b.addEventListener('click', () => {
      removeToast(o.id);
      a.onClick();
    });
    row.append(b);
  }
  box.append(title, body, row);
  root().append(box);
  return box;
}
