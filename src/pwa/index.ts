import { initInstall } from './install';
import { registerServiceWorker } from './register';

/** Called once from src/main.ts on every page. */
export function initPwa(): void {
  registerServiceWorker();
  initInstall();
}
