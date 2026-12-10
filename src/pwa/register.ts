// Service worker registration and the update flow.
// A new version waits until the person taps "Reload": code is never swapped in the middle of a form.
import './pwa.css';
import { tt } from './text';
import { showToast } from './toast';

let reloading = false;
let userAskedForUpdate = false;

function isDevServer(): boolean {
  // The Vite dev server serves source modules from /src/. A production build never does.
  return document.querySelector('script[src^="/src/"]') !== null;
}

function offerUpdate(worker: ServiceWorker): void {
  showToast({
    id: 'pwa-update',
    role: 'status',
    title: tt('pwa.update.title', 'A new version is available'),
    body: tt('pwa.update.body', 'Reload to get the latest CleanConnect. Finish what you are doing first.'),
    actions: [
      {
        label: tt('pwa.update.reload', 'Reload'),
        primary: true,
        onClick: () => {
          userAskedForUpdate = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        },
      },
      { label: tt('pwa.update.later', 'Later'), onClick: () => undefined },
    ],
  });
}

function watch(reg: ServiceWorkerRegistration): void {
  // A worker already waiting (found on a later visit), or one that finishes installing while the page is open.
  if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const next = reg.installing;
    if (!next) return;
    next.addEventListener('statechange', () => {
      // "installed" with a controller means an UPDATE. Without a controller it is the first install: say nothing.
      if (next.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(next);
    });
  });
  // Look for a new version when the app comes back to the foreground (at most once every 10 minutes).
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < 10 * 60_000) return;
    last = Date.now();
    reg.update().catch(() => undefined);
  });
}

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || isDevServer()) return;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first install also fires this (clients.claim). Reload only when the person asked for the update.
    if (!userAskedForUpdate || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const start = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(watch)
      .catch(() => undefined); // blocked (private mode, test runner) or offline: the site works without it
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}
