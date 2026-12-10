import { initInstall } from './install';
import { registerServiceWorker } from './register';

/** Called once from src/main.ts on every page. */
export function initPwa(): void {
  registerServiceWorker();
  initInstall();
}

/**
 * Docs/06 W6: on sign-out (and "sign out of all devices") drop the runtime caches. The shell cache holds only
 * public files. Vera calls this from the SIGNED_OUT handler; the pro checklist store is added to it with that feature.
 */
export async function clearAppCaches(): Promise<void> {
  if (!('caches' in window)) return;
  for (const name of await caches.keys()) {
    if (name.startsWith('cc-assets-')) await caches.delete(name);
  }
}
