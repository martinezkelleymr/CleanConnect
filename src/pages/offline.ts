// The page the service worker shows when a navigation fails because the network is down.
// It is served at the URL the person asked for, so "Try again" reloads that URL.
import '../main';
import { onLocaleChange } from '../main';
import { applyPwaText } from '../pwa/text';

applyPwaText();
onLocaleChange(() => applyPwaText());

document.getElementById('offline-retry')?.addEventListener('click', () => {
  window.location.reload();
});
