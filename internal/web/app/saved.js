// ---------- saved pages and offline ----------
//
// While online, sw.js is told every day the picker offers and saves them (again only when
// their menus changed). Opening the site, it shows a saved page once the server confirmed it
// is current, or else the new page (see openedPage in sw.js). When the server takes too long
// for that, it shows the saved page, marked with data-saved (the time it was saved) and
// data-saved-days, to be checked here. Until the server answers, the
// visitor counts as offline: the picker offers only the saved days, so no tap leads to a day
// that can't be shown. The notice saying so waits OFFLINE_AFTER, so it doesn't flash when the
// answer comes quickly, unless the device says it is offline or the request fails.
// checkSaved asks sw.js whether the page is current (see refreshPage in sw.js); once the
// server answered:
//   - the notice goes (if shown) and every day is back,
//   - if the menus changed, what changed shows where the visitor is (see updateMenus; sw.js
//     saved them meanwhile): the dishes and canteens that changed fade in anew, the rest stays
//     as it is, and so does the dish they opened,
//   - if only the site changed (a deploy), the page stays as it is: loading it again would
//     flash just as it opened. sw.js saved the new version, which opens on the next start.
// Without an answer it asks again as soon as the connection is back (see the connection). A
// saved day switched to in place is checked by sw.js before it comes (see checkedPage), so it
// isn't marked.

const OFFLINE_AFTER = 1000;
const dayOf = (link) => new URL(link.href).searchParams.get('day');
let dayLinks = [...document.querySelectorAll('[data-day-link]')];
const offlineNotice = document.getElementById('offline');
let shownAt = Date.now(); // when the menus shown last came from the server (see showOffline)
let recheck = null; // checkSaved's question, until the server answered it

function checkSaved() {
  const saved = Number(body.dataset.saved);
  if (!saved) return false;
  showSavedDayNotice();
  showSavedDays();
  const showSoon = setTimeout(() => { if (connection !== 'online') showOffline(); }, OFFLINE_AFTER);
  if (offlineNow()) setConnection('offline');
  const date = body.dataset.date;
  let answered = false;
  const ask = () => (answered ? Promise.resolve() : askWorker({ refresh: body.dataset.date })).then((answer) => {
    if (!answer?.online || answered) return;
    answered = true;
    recheck = null;
    if (answer.version) savedVersion = answer.version;
    clearTimeout(showSoon);
    setConnection('online');
    offlineNotice.hidden = true;
    for (const link of dayLinks) offerDay(link, true);
    if (!answer.changed) {
      saveDays();
      return;
    }
    if (answer.reload) location.reload(); // the day has passed
    // Unless the visitor went to another day meanwhile.
    else if (body.dataset.date === date && !switching) updateMenus(answer.before);
  });
  recheck = ask;
  ask().then(() => { if (!answered) showOffline(); }); // the server couldn't be reached
  return true;
}

// updateMenus shows the newer menus of the day shown that sw.js found (see checkSaved), given
// the copy shown (before): only what changed, where the visitor is (see mergeMenus). A dish
// opening or closing finishes first. Without the copy shown, or for newer menus built for
// other CSS and JavaScript (after a deploy), all the menus fade in anew, as switching days
// does (which loads the page again for another version), the visitor staying where they were
// (see rememberPlace).
async function updateMenus(before) {
  while (animating) await new Promise((resolve) => setTimeout(resolve, 50));
  const doc = await fetch(location.href, { headers: { 'X-Mensaplan-Page': '1' } })
    .then((response) => (response.ok ? response.text() : null))
    .then((html) => html && new DOMParser().parseFromString(html, 'text/html'))
    .catch(() => null);
  if (!doc || body.dataset.date !== doc.body.dataset.date || switching) return; // another day meanwhile
  if (!before || versionOf(doc) !== versionOf(document)) {
    switchDay(location.href, false, () => {}, true);
    return;
  }
  await mergeMenus(new DOMParser().parseFromString(before, 'text/html'), doc);
}

// mergeMenus puts the newer menus of doc in place of those shown, which came as old, but only
// where the two differ: a dish whose name, description, price, allergens, nutrition or photo
// changed, or that came or went, and a canteen whose name or hours changed, or that came or
// went. Those fade out, change all at the same moment once their new photos are loaded
// (at most SETTLE_WAIT), and fade back in; everything else stays as it is, so most of the
// time nothing on the screen moves, and when only the days in the picker changed (every
// morning) nothing shows at all. The open dish stays open, also when it changed, and the
// page stays scrolled where it was. old and doc are compared rather than what is shown,
// which this script changed (prices, order, the open dish).
const CHANGE_FADE = 200;
async function mergeMenus(old, doc) {
  const byId = (d) => new Map([...d.querySelectorAll('#canteens .canteen')].map((card) => [card.dataset.id, card]));
  const [oldCards, newCards, liveCards] = [byId(old), byId(doc), byId(document)];
  const [oldDishes, newDishes, liveDishes] = [dishesByKey(old), dishesByKey(doc), dishesByKey(document)];
  // The canteens that stay, to be changed dish by dish; the others change as a whole.
  const kept = new Set([...newCards.keys()].filter((id) => oldCards.has(id) && liveCards.has(id)
    && headOf(oldCards.get(id)) === headOf(newCards.get(id))));
  const cardOf = (dish) => dish.closest('.canteen').dataset.id;
  const liveList = (fresh) => liveCards.get(cardOf(fresh))?.querySelector(`.dishes[data-meal="${fresh.closest('.dishes').dataset.meal}"]`);
  // A dish in a list the canteen didn't have: the whole canteen changes.
  for (const fresh of newDishes.values()) {
    if (kept.has(cardOf(fresh)) && !liveList(fresh)) kept.delete(cardOf(fresh));
  }

  // What changes: [new, shown] pairs (shown is null for one that came), and what goes.
  const cardsIn = [...newCards].filter(([id]) => !kept.has(id)).map(([id, fresh]) => [fresh, liveCards.get(id) || null]);
  const cardsOut = [...liveCards].filter(([id]) => !newCards.has(id)).map(([, live]) => live);
  // A dish whose name changed is the same dish when it is at the same place in its list.
  const at = (dish) => `${cardOf(dish)}|${dish.closest('.dishes').dataset.meal}|${dish.dataset.order}`;
  const goneAt = new Map([...oldDishes].filter(([key]) => !newDishes.has(key)).map(([key, dish]) => [at(dish), key]));
  const renamed = new Map(); // its key now -> its key before
  for (const [key, fresh] of newDishes) {
    if (!oldDishes.has(key) && goneAt.has(at(fresh))) renamed.set(key, goneAt.get(at(fresh)));
  }
  const dishesIn = [];
  const orders = [];
  for (const [key, fresh] of newDishes) {
    if (!kept.has(cardOf(fresh))) continue;
    const was = oldDishes.get(renamed.get(key) || key);
    const live = liveDishes.get(renamed.get(key) || key);
    if (!was || !live) dishesIn.push([fresh, null]);
    else if (servedAs(was) !== servedAs(fresh)) dishesIn.push([fresh, live]);
    else if (live.dataset.order !== fresh.dataset.order) orders.push([live, fresh.dataset.order]);
  }
  const renamedFrom = new Set(renamed.values());
  const dishesOut = [...liveDishes]
    .filter(([key, live]) => !newDishes.has(key) && !renamedFrom.has(key) && kept.has(cardOf(live)))
    .map(([, live]) => live);

  const going = [...cardsOut, ...dishesOut, ...[...cardsIn, ...dishesIn].map(([, live]) => live).filter(Boolean)];
  const coming = [...cardsIn, ...dishesIn].map(([fresh]) => fresh);
  // Their photos as the mode wants them, before they load; only now, as old and doc had to be
  // compared as the server sent them.
  for (const el of coming) showPhotos(el);
  // Where the dishes that came go, before they leave doc for this page: a page parsed by
  // DOMParser loads no photos, so the photos below couldn't be loaded there.
  const listFor = new Map(dishesIn.filter(([, live]) => !live).map(([fresh]) => [fresh, liveList(fresh)]));
  for (const el of coming) document.adoptNode(el);
  // The open dish's new copy, when it changed, opens with its large photo, loaded first.
  const openNow = settings.openAll === true ? null : grid.querySelector('.dish details[open]')?.closest('.dish');
  const openFresh = openNow && dishesIn.find(([, live]) => live === openNow)?.[0];
  const decoded = (src) => {
    const img = new Image();
    img.src = src;
    return img.decode().catch(() => {});
  };
  const photos = [
    ...dishesIn.map(([fresh]) => fresh.querySelector('.thumb')),
    ...cardsIn.flatMap(([card]) => [...card.querySelectorAll(`.dishes[data-meal="${state.meal}"] .thumb`)]),
  ].filter(Boolean).map((img) => decoded(img.getAttribute('src')));
  let openReady = false; // read when the dish opens, which mustn't wait (see below)
  const openPhoto = openFresh ? loadPhoto(openFresh.querySelector('details'), SETTLE_WAIT) : Promise.resolve(false);
  openPhoto.then((ok) => { openReady = ok; });
  const fades = reduceMotion.matches ? []
    : going.map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CHANGE_FADE, fill: 'forwards' }));
  await Promise.all([
    Promise.race([Promise.all([...photos, openPhoto]), new Promise((resolve) => setTimeout(resolve, SETTLE_WAIT))]),
    ...fades.map((fade) => fade.finished.catch(() => {})),
  ]);
  while (animating) await new Promise((resolve) => setTimeout(resolve, 50));
  if (switching || body.dataset.date !== doc.body.dataset.date) return; // another day meanwhile

  // All at once, between two frames: where the visitor is, the changes, then back there.
  const open = settings.openAll === true ? null : grid.querySelector('.dish details[open]')?.closest('.dish');
  const openState = open && { key: dishKey(open), nutrition: nutritionShown(open) };
  const place = placeOnScreen(open);
  const replaced = new Map();
  for (const [fresh, live] of [...dishesIn, ...cardsIn]) {
    if (live) {
      live.replaceWith(fresh);
      replaced.set(live, fresh);
    } else if (fresh.matches('.canteen')) {
      grid.append(fresh); // laid out with the others below (see placeCards)
    } else {
      listFor.get(fresh).append(fresh);
    }
  }
  for (const el of [...cardsOut, ...dishesOut]) el.remove();
  for (const [live, order] of orders) live.dataset.order = order;
  showAroundMenus(doc);

  const added = coming.flatMap((el) => (el.matches('.dish') ? [el] : [...el.querySelectorAll('.dish')]));
  // Loaded above: no need to wait for it to come near the screen (a lazy photo in the meal
  // not shown wouldn't load at all in Safari).
  for (const [fresh] of dishesIn) {
    const thumb = fresh.querySelector('.thumb');
    if (thumb) thumb.loading = 'eager';
  }
  cards = [...grid.querySelectorAll('.canteen')];
  for (const [card] of cardsIn) {
    markFavourite(card);
    for (const list of card.querySelectorAll('.dishes')) addBudgetLabel(list);
  }
  showPrices(added);
  markStarred(added);
  const lists = new Set([...added, ...orders.map(([live]) => live)].map((dish) => dish.parentElement));
  for (const list of lists) sortDishes(list);
  if (settings.openAll === true) {
    for (const dish of added) openFully(dish.querySelector('details'));
  }
  // The open dish, if it changed or its canteen did, opens again in its new copy.
  const reopened = openState && !open.isConnected
    ? replaced.get(open) || [...grid.querySelectorAll('.dish')].find((dish) => dishKey(dish) === openState.key) : null;
  let waiting = null;
  if (reopened) {
    const details = reopened.querySelector('details');
    reopen(details, openState.nutrition);
    if (reopened === openFresh) {
      setExpanded(details, openReady);
    } else {
      reopened.style.opacity = '0'; // until its large photo is there, see below
      waiting = reopened;
    }
  }
  searchText = buildSearchText();
  showLanguage(); // the new elements' attributes
  showDistances();
  refreshStatus();
  apply();
  markCalendar();
  showOtherDay();
  if (place) {
    const anchor = replaced.get(place.el) || (place.el === open && reopened) || place.el;
    if (anchor.isConnected) window.scrollBy(0, anchor.getBoundingClientRect().top - place.top);
  }

  for (const el of coming) {
    if (el !== waiting && !reduceMotion.matches) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CHANGE_FADE, easing: 'ease-out' });
  }
  saveDays();
  if (waiting) {
    setExpanded(waiting.querySelector('details'), await loadPhoto(waiting.querySelector('details'), CHANGE_FADE));
    waiting.style.opacity = '';
    if (!reduceMotion.matches) waiting.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CHANGE_FADE, easing: 'ease-out' });
  }
}

// dishesByKey lists the dishes of a page by their key (see dishKey), each with which of the
// dishes of that name in its list it is, in the source's order: a canteen may serve a dish
// twice, at two counters.
function dishesByKey(d) {
  const dishes = [...d.querySelectorAll('#canteens .dish')].sort((a, b) => a.dataset.order - b.dataset.order);
  const map = new Map();
  for (const dish of dishes) {
    let n = 0;
    while (map.has(`${dishKey(dish)}|${n}`)) n++;
    map.set(`${dishKey(dish)}|${n}`, dish);
  }
  return map;
}

// What the server sent for a dish, but for its place in the list, and for a canteen, but for
// its dishes: what tells whether it changed (see mergeMenus).
const servedAs = (dish) => dish.outerHTML.replace(/ data-order="\d+"/, '');
function headOf(card) {
  const copy = card.cloneNode(true);
  for (const list of copy.querySelectorAll('.dishes')) list.remove();
  return copy.outerHTML;
}

// placeOnScreen notes what to keep in place on the screen while the menus change: the open
// dish, or else the card closest to the top of the screen, with how far from the top it is.
function placeOnScreen(open) {
  const below = topbar.getBoundingClientRect().bottom;
  const el = open || [...grid.querySelectorAll('.canteen')]
    .filter((card) => card.offsetParent && card.getBoundingClientRect().bottom > below)
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
  return el && { el, top: el.getBoundingClientRect().top };
}

const nutritionShown = (dish) => dish.querySelector('[data-nutrition-toggle]')?.getAttribute('aria-expanded') === 'true';

// reopen opens a dish again as it was, its list of all nutrition values too if that showed;
// its large photo is up to the caller.
function reopen(details, nutrition) {
  addDetail(details);
  addSummary(details);
  details.open = true;
  const toggle = details.querySelector('[data-nutrition-toggle]');
  if (nutrition && toggle) {
    toggle.setAttribute('aria-expanded', 'true');
    addNutrition(details).hidden = false;
  }
}

// rememberPlace notes where the visitor is in the menus, for restorePlace to bring them back
// there once newer menus replaced them: the open dish (only one is open, see toggleDish), with
// its list of all nutrition values, and the card closest to the top of the screen, each with
// how far from the top of the screen it is. A dish is known by its canteen, meal and name.
const dishKey = (dish) => [dish.closest('.canteen').dataset.id, dish.closest('.dishes').dataset.meal, dish.dataset.name].join('|');
function rememberPlace() {
  const top = (el) => el.getBoundingClientRect().top;
  const below = topbar.getBoundingClientRect().bottom;
  const card = [...grid.querySelectorAll('.canteen')]
    .filter((c) => c.offsetParent && c.getBoundingClientRect().bottom > below)
    .sort((a, b) => top(a) - top(b))[0];
  const open = settings.openAll === true ? null : grid.querySelector('.dish details[open]')?.closest('.dish');
  return {
    card: card && { id: card.dataset.id, top: top(card) },
    open: open && {
      key: dishKey(open),
      top: top(open),
      nutrition: nutritionShown(open),
    },
  };
}

// restorePlace opens the dish that was open again, with its large photo once loaded (within a
// moment), and scrolls so that it, or else the card, is where it was on the screen.
async function restorePlace(place) {
  let anchor = null;
  let at = 0;
  const dish = place.open && [...grid.querySelectorAll('.dish')].find((d) => dishKey(d) === place.open.key);
  if (dish) {
    const details = dish.querySelector('details');
    reopen(details, place.open.nutrition);
    setExpanded(details, await loadPhoto(details, 1000));
    [anchor, at] = [dish, place.open.top];
  } else if (place.card) {
    anchor = grid.querySelector(`.canteen[data-id="${CSS.escape(place.card.id)}"]`);
    at = place.card.top;
  }
  if (anchor?.offsetParent) window.scrollTo(0, window.scrollY + anchor.getBoundingClientRect().top - at);
}

// askWorker sends sw.js a message and waits for its answer; undefined if it has none.
function askWorker(message) {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve(e.data);
    worker.postMessage(message, [channel.port2]);
  });
}

// showOffline shows the offline notice, with the time the menus shown were saved, or came
// from the server.
function showOffline() {
  const saved = Number(body.dataset.saved) || shownAt;
  offlineNotice.hidden = false;
  setText(document.getElementById('offline-text'), 'offline', mode()
    ? `${isoDate(saved)}T${new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(saved)}`
    : new Intl.DateTimeFormat('de-CH', {
      timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(saved).replace(',', ''));
}

// Offline, only the days the worker saved can open: any other would wait for a connection
// that isn't there (iPhones in flight mode don't fail such a request, they keep it waiting),
// with the placeholders up. So the picker greys them out when it opens offline, and a day
// picked offline opens only once the worker confirms it has it. A worker that doesn't answer
// in time (one from before this question existed) is trusted as before; no worker at all
// means no saved days.
function savedDaysNow() {
  const answer = askWorker({ savedDays: true }).then((days) => (Array.isArray(days) ? days : []));
  const unsure = new Promise((resolve) => setTimeout(resolve, 500, null));
  return Promise.race([answer, unsure]);
}
function reachable(link) {
  if (!offlineNow()) return Promise.resolve(true);
  return savedDaysNow().then((days) => days === null || days.includes(dayOf(link)));
}
function markOfflineDays() {
  if (!offlineNow()) return;
  savedDaysNow().then((days) => {
    if (days === null) return;
    for (const link of dayLinks) {
      if (link.getAttribute('aria-current') !== 'page' && !days.includes(dayOf(link))) offerDay(link, false);
    }
  });
}
// Back online, a page from the network offers every day again (a saved one waits for its
// check, see checkSaved).
window.addEventListener('online', () => {
  if (!body.dataset.saved) for (const link of dayLinks) offerDay(link, true);
});

// showSavedDays leaves only the saved days pickable; the others are greyed out in place, so
// the weeks keep their shape.
function showSavedDays() {
  const days = (body.dataset.savedDays || '').split(' ');
  for (const link of dayLinks) offerDay(link, days.includes(dayOf(link)));
}

function offerDay(link, on) {
  link.classList.toggle('unsaved', !on);
  if (on) {
    link.removeAttribute('aria-disabled');
    link.removeAttribute('tabindex');
  } else {
    link.setAttribute('aria-disabled', 'true');
    link.tabIndex = -1;
  }
}

// A saved page is saved for its day, so it lacks the server's note when the address has no
// day and today has no menus ("No menus for Saturday 31 October. Showing Monday 2 November.").
function showSavedDayNotice() {
  if (new URL(location.href).searchParams.has('day') || body.dataset.date === zurichDate()) return;
  const long = (lang, date) => (mode() ? isoDate(date) : new Intl.DateTimeFormat(lang === 'de' ? 'de-CH' : 'en-GB', {
    timeZone: 'Europe/Zurich', weekday: 'long', day: 'numeric', month: 'long',
  }).format(date));
  const shown = new Date(`${body.dataset.date}T12:00:00Z`);
  const el = Object.assign(document.createElement('p'), { className: 'notice' });
  el.append(...['en', 'de'].map((lang) => {
    const [first, second] = [long(lang, new Date()), long(lang, shown)];
    return Object.assign(document.createElement('span'), {
      lang, textContent: textIn(lang, 'noMenusToday').replace('%s', first).replace('%s', second),
    });
  }));
  offlineNotice.after(el);
}

// The version of the static files that is current, for sw.js to save every day with (see
// save there): this page's, unless sw.js saved a newer one since the page opened (a deploy,
// see checkSaved).
let savedVersion = versionOf(document);
function saveDays() {
  const today = zurichDate();
  const days = dayLinks.map(dayOf).filter((day) => day >= today);
  navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ save: days, version: savedVersion }));
}
