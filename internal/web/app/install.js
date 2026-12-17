// ---------- using the site as an app ----------
//
// On phones and tablets the settings offer to add the site to the home screen, from where
// it opens full screen (see manifest.json). Chrome on Android can do that itself: it offers
// it with the beforeinstallprompt event, and the button then opens Chrome's own dialog.
// Everywhere else the button opens a sheet that shows how. Once the site runs from the home
// screen, the entry is gone.

const appSetting = document.getElementById('app-setting');
const installSheet = document.getElementById('install');
// iPads report themselves as Macs, but Macs have no touch screen.
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent);
const runsAsApp = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installPrompt = null;

function showAppSetting() {
  appSetting.hidden = runsAsApp || !(isIOS || isAndroid);
  appSetting.querySelector('[data-guide]').hidden = installPrompt !== null;
  appSetting.querySelector('[data-prompt]').hidden = installPrompt === null;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // no install banner of Chrome's own: the settings offer it
  installPrompt = e;
  showAppSetting();
});
window.addEventListener('appinstalled', () => { appSetting.hidden = true; });

document.getElementById('app-install').addEventListener('click', () => {
  if (installPrompt) {
    installPrompt.prompt();
    installPrompt = null; // usable once; Chrome sends a new one if the visitor said no
    showAppSetting();
    return;
  }
  for (const steps of installSheet.querySelectorAll('[data-os]')) {
    steps.hidden = steps.dataset.os !== (isIOS ? 'ios' : 'android');
  }
  openSheet(installSheet);
});
closesSheet(installSheet, document.getElementById('close-install'));
swipeCloses(installSheet);
