// ---------- start ----------
//
// Apply the saved settings while the placeholder cards are showing, then swap them for the
// menus. This all happens before the browser draws again, so nothing visibly jumps.

// The settings applied to the day's menus: here, and for each day switched to (showDay).
function setUpMenus() {
  showPrices();
  for (const card of cards) markFavourite(card);
  markStarred([...document.querySelectorAll('.dish')]);
  for (const list of document.querySelectorAll('.dishes')) addBudgetLabel(list);
  sortAllDishes();
  if (settings.openAll === true) openAll(true);
  showDistances();
  refreshStatus();
  apply();
}

function markFavourite(card) {
  card.querySelector('[data-favourite]').setAttribute('aria-pressed', String(settings.fav.includes(card.dataset.id)));
}

// Each list of dishes gets an "Over budget" label, shown above the dishes over the budget.
function addBudgetLabel(list) {
  const label = Object.assign(document.createElement('li'), { className: 'over-budget', hidden: true });
  setText(label, 'overBudget');
  list.append(label);
}

showLanguage();
showPhotos();
if (mode() === 'informatiker') nerdText();
labelSelects();
showSettingsSheet();
showAppSetting();
showMealLabel();
setUpMenus();
root.classList.remove('loading');
lastLayout = '';
placeCards(); // again, now that the cards can be measured
// The menus show once the photos on the first screen are there, fading in over the
// placeholders if those showed (see boot.js). Nothing is drawn while this is checked.
const shown = () => {
  if (switching) return; // new menus came meanwhile (see checkSaved), shown by switchDay
  if (root.classList.contains('waiting')) fadeInMenus();
  root.classList.remove('loading');
  placeCards(); // if anything changed while hidden
};
const firstScreen = firstPhotos();
if (firstScreen.length) {
  root.classList.add('loading');
  photosSettled(firstScreen).then(shown);
} else {
  shown();
}
markCalendar();
showOtherDay();
setShift(0);
setInterval(() => { refreshStatus(); markCalendar(); showOtherDay(); }, 60 * 1000);
if (settings.near === true) locate();
keepOffline();
setTimeout(askDayMenus, DAY_MENUS_DELAY);
// The usage report goes out a few seconds after the menus are up, so it never holds
// anything up; a failure changes nothing (see sendStats).
const STATS_KEY = 'mp-stats'; // the day of the last report
const STATS_DELAY = 3000;
setTimeout(() => { try { sendStats(); } catch { /* no report today */ } }, STATS_DELAY);
