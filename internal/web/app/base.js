// Mensaplan Zürich in the browser.
//
// The server renders the same page for everyone: every menu of the day, every text in English
// and German. The visitor's settings live in localStorage ("mp"); the only thing that leaves
// the browser is the anonymous daily usage report (see sendStats), which says which features
// are on, never what is chosen in them. This script:
//   1. applies them when the page loads (boot.js has already set language and theme): prices,
//      filters, budget, favourite (or nearest) canteens first, starred dishes marked and first,
//   2. filters instantly (search, lunch/dinner, and the diet, campus, allergen and "open now"
//      settings) by hiding elements,
//   3. opens one dish at a time, animated, centred on screen, with its photo large,
//   4. applies settings the moment they change and saves them,
//   5. lets sw.js keep every day the picker offers for use offline.

// Whether the server can be reached, as sw.js tells (see the connection, further down):
// 'online', 'offline' or 'unknown'. Offline also when the device says so.
let connection = 'unknown';
const offlineNow = () => navigator.onLine === false || connection === 'offline';

const body = document.body;
const root = document.documentElement;
const allTexts = JSON.parse(body.dataset.texts || '{}'); // {en: {...}, de: {...}}
const grid = document.getElementById('canteens');
const topbar = document.getElementById('topbar');
// The day's canteens, and whether the day is today; both change when another day is picked
// (see switchDay). Today is decided here rather than by the server, because a page saved for
// offline use (sw.js) may be shown on a later day.
let cards = [...document.querySelectorAll('.canteen')];
let isToday = body.dataset.date === zurichDate();
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// ---------- the settings, kept in this browser only ----------

// The settings carry their format's version, settings.v. A visitor's saved settings may be
// from any earlier version, so on load they are brought up to date one step at a time,
// never thrown away. To change the format: add a step to MIGRATIONS and raise
// SETTINGS_VERSION. boot.js reads lang and theme before this runs, so those two keep their
// meaning in every version.
const SETTINGS_VERSION = 2;
const MIGRATIONS = {
  // 0, settings saved before they had a version: the same format as version 1, which added
  // the nutrition setting (off unless set).
  0: (s) => s,
  // 1: the "always show nutrition" setting is gone.
  1: (s) => {
    delete s.nutrition;
    return s;
  },
};

function readSettings() {
  let parsed = {};
  try {
    parsed = JSON.parse(localStorage.getItem('mp') || '{}');
  } catch { /* storage unavailable or broken: defaults */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  // Settings from a newer version (after a rollback) are kept as they are: this version
  // uses what it knows and ignores the rest.
  for (let v = Number.isInteger(parsed.v) ? parsed.v : 0; v < SETTINGS_VERSION; v++) {
    parsed = MIGRATIONS[v](parsed);
    parsed.v = v + 1;
  }
  return parsed;
}

function saveSettings() {
  try { localStorage.setItem('mp', JSON.stringify(settings)); } catch { /* not saved, still applied */ }
}

const settings = readSettings();
for (const key of ['campuses', 'hide', 'fav', 'star']) {
  if (!Array.isArray(settings[key])) settings[key] = [];
}
// The language is saved only once the visitor picks one; until then it follows the browser
// (boot.js has set <html lang> to it), so other settings don't save it in passing.
if (settings.lang !== 'de' && settings.lang !== 'en') delete settings.lang;
const browserLang = root.lang === 'de' ? 'de' : 'en';
const language = () => settings.lang || browserLang;

// A mode is a hidden variant of the page (see modes in i18n.go), which the visitor has to
// find: some texts change, and the dish photos show as ASCII art. Like the language, it is
// kept in the settings and never sent to the server; boot.js sets <html data-mode> before
// anything is drawn. '' is the page without a mode.
const MODES = ['informatiker'];
const mode = () => (MODES.includes(settings.mode) ? settings.mode : '');
// The Informatiker mode writes umlauts as ae, oe and ue (see nerdText).
const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' };
const asciiUmlauts = (s) => s.replace(/[äöüÄÖÜ]/g, (c) => UMLAUTS[c]);
