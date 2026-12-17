// ---------- sorting canteens by distance ----------
//
// The browser is asked for the visitor's location on each visit while the setting is on. It
// is only used here: never stored, never sent.

let here = null; // {lat, lng}
const nearError = document.getElementById('near-error');

// Metres between the visitor and a canteen (haversine formula).
function distance(card) {
  const lat = Number(card.dataset.lat);
  const lng = Number(card.dataset.lng);
  if (!here || !lat) return Infinity;
  const rad = Math.PI / 180;
  const a = Math.sin((lat - here.lat) * rad / 2) ** 2
    + Math.cos(here.lat * rad) * Math.cos(lat * rad) * Math.sin((lng - here.lng) * rad / 2) ** 2;
  return 2 * 6371e3 * Math.asin(Math.sqrt(a));
}

// "350 m", "1.2 km", "74 km".
function formatDistance(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 10e3 ? 1 : 0)} km`;
}

function showDistances() {
  for (const card of cards) {
    const label = card.querySelector('[data-distance]');
    const m = settings.near === true ? distance(card) : Infinity;
    label.hidden = m === Infinity;
    label.textContent = m === Infinity ? '' : ` · ${formatDistance(m)}`;
  }
}

// The canteens glide to their new places.
function reorderCards() {
  flip(cards, () => {
    showDistances();
    apply();
  });
}

function locationFailed() {
  settings.near = false;
  saveSettings();
  here = null;
  showSettingsSheet();
  setText(nearError, 'nearFailed');
  nearError.hidden = false;
  reorderCards();
}

function locate() {
  nearError.hidden = true;
  if (settings.near !== true) {
    here = null;
    reorderCards();
    return;
  }
  if (!navigator.geolocation) {
    locationFailed();
    return;
  }
  navigator.geolocation.getCurrentPosition((position) => {
    if (settings.near !== true) return; // turned off meanwhile
    here = { lat: position.coords.latitude, lng: position.coords.longitude };
    reorderCards();
  }, locationFailed, { maximumAge: 5 * 60 * 1000, timeout: 15 * 1000 });
}
