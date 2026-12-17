// ---------- the connection ----------
//
// sw.js sees every request to the server, so it knows best whether the server can be
// reached, and tells this page whenever that changes (see the connection in sw.js); the
// device's own word only counts when it says offline, as iPhones say they are online in
// flight mode too. So every PROBE_EVERY while the page is in view, sw.js asks the server
// (a few hundred bytes); also as soon as the page comes back into view or the device says it
// is online. That way going offline is noticed also while nothing is tapped, and coming back
// too. While offline, the notice shows whatever day is shown and the picker offers only the
// saved days. Once the server answers again, the notice goes, every day is offered again, and
// a saved copy being shown is checked (see checkSaved).

const PROBE_EVERY = 10000;

function setConnection(state) {
  if ((state !== 'online' && state !== 'offline') || state === connection) return;
  connection = state;
  if (state === 'offline') {
    showOffline();
    markOfflineDays();
    return;
  }
  offlineNotice.hidden = true;
  for (const link of dayLinks) offerDay(link, true);
  if (recheck) recheck();
  else saveDays();
}

function probe() {
  if (document.visibilityState === 'visible') askWorker({ probe: true }).then(setConnection);
}
setInterval(probe, PROBE_EVERY);
document.addEventListener('visibilitychange', probe);
window.addEventListener('online', probe);
window.addEventListener('offline', () => setConnection('offline'));
navigator.serviceWorker?.addEventListener('message', (e) => setConnection(e.data?.connection));
// Messages from sw.js otherwise wait for DOMContentLoaded, which a script from elsewhere
// (Cloudflare's analytics) holds up while it hangs in flight mode.
navigator.serviceWorker?.startMessages?.();

function keepOffline() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => { /* no offline copies, nothing else changes */ });
  // A worker still running may know it is offline already. That it was online is no news: it
  // may have been, before the connection went.
  askWorker({ connection: true }).then((state) => { if (state === 'offline') setConnection(state); });
  // A saved page saves the days once the check finds the server (see checkSaved).
  if (!checkSaved()) saveDays();
}
