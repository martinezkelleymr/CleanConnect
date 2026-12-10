// Install prompt. Android and desktop Chromium: capture beforeinstallprompt and offer our own button.
// iPhone and iPad (Safari): there is no prompt event, so show "Share, then Add to Home Screen".
// Never nags: shown only on the home page (or where a [data-install-slot] exists), once after a short wait,
// and a dismissal is remembered for 90 days. Nothing is shown inside the installed app.
import { tt } from './text';
import { removeToast, showToast } from './toast';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISSED_KEY = 'cc.install.dismissed'; // timestamp (ms)
const INSTALLED_KEY = 'cc.install.installed';
const SNOOZE_MS = 90 * 24 * 60 * 60 * 1000;
const SHOW_AFTER_MS = 4000;
const TOAST_ID = 'pwa-install';

let deferred: BeforeInstallPromptEvent | null = null;
let timer: number | undefined;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the prompt may show again next visit, which is acceptable */
  }
}

export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac with a touch screen.
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function snoozed(): boolean {
  if (read(INSTALLED_KEY)) return true;
  const at = Number(read(DISMISSED_KEY));
  return Number.isFinite(at) && at > 0 && Date.now() - at < SNOOZE_MS;
}

function dismiss(): void {
  write(DISMISSED_KEY, String(Date.now()));
}

function mayShowHere(): boolean {
  return document.body.dataset.page === 'home' || document.querySelector('[data-install-slot]') !== null;
}

function show(): void {
  if (isStandalone() || snoozed() || !mayShowHere() || document.getElementById(TOAST_ID)) return;
  const title = tt('install.title', 'Install CleanConnect');
  if (deferred) {
    const event = deferred;
    showToast({
      id: TOAST_ID,
      role: 'region',
      label: tt('install.region', 'Install the app'),
      title,
      body: tt('install.body', 'Add CleanConnect to your home screen to open it faster.'),
      actions: [
        {
          label: tt('install.button', 'Install'),
          primary: true,
          onClick: () => {
            deferred = null;
            void event
              .prompt()
              .then(() => event.userChoice)
              .then((choice) => {
                if (choice.outcome === 'dismissed') dismiss();
              })
              .catch(() => dismiss());
          },
        },
        { label: tt('install.dismiss', 'Not now'), onClick: dismiss },
      ],
    });
  } else if (isIos()) {
    showToast({
      id: TOAST_ID,
      role: 'region',
      label: tt('install.region', 'Install the app'),
      title,
      body: tt('install.ios.body', 'Tap the Share button, then choose Add to Home Screen.'),
      actions: [{ label: tt('install.dismiss', 'Not now'), onClick: dismiss }],
    });
  }
}

function schedule(): void {
  if (timer !== undefined || isStandalone() || snoozed() || !mayShowHere()) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    show();
  }, SHOW_AFTER_MS);
}

export function initInstall(): void {
  if (isStandalone()) return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep Chrome's own mini-bar away; we offer the button on the home page
    deferred = e as BeforeInstallPromptEvent;
    schedule();
  });
  window.addEventListener('appinstalled', () => {
    write(INSTALLED_KEY, String(Date.now()));
    deferred = null;
    removeToast(TOAST_ID);
  });
  if (isIos()) schedule();
}
