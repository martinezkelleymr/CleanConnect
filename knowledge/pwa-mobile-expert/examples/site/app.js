// Register the service worker and handle the Android install prompt.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

let deferredPrompt = null;
const btn = document.getElementById('install');
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; btn.hidden = false; });
btn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;   // { outcome: 'accepted' | 'dismissed' }
  deferredPrompt = null;             // the event can be used only once
  btn.hidden = true;
});
addEventListener('appinstalled', () => { btn.hidden = true; });
