// ---------- switching days in place ----------
//
// Another day replaces the menus on this page rather than loading a new one, so the picker
// closes smoothly and nothing else on the page moves. The day's page is fetched through
// sw.js: a saved day comes as soon as the server confirms it is current, mostly within the
// fade-out (see checkedPage in sw.js), and offline at once. Meanwhile the old menus fade
// out, and the photos the new day will likely show first start loading (preloadPhotos). As
// soon as the old menus have faded and the new ones are ready, with their first photos, they
// fade in, also while the picker is still closing. Only if that takes SKELETON_AFTER longer
// (new menus coming from the server, a slow connection) do the placeholder cards show in
// their place, so the screen is never empty for long. The address changes too, so the back
// button and shared links work as before.
//
// If the day doesn't come within SWITCH_WAIT (iPhones in flight mode keep a request waiting
// instead of failing it), the menus shown stay. A page built for other CSS and JavaScript
// (after a deploy) is opened the usual way instead.
//
// With keep, it is the same day with newer menus (see updateMenus): the visitor stays where
// they were (see rememberPlace), with the same meal, and no placeholders show, as the menus
// come from sw.js, which just saved them.

const SWITCH_WAIT = 8000;
const FADE_OUT = 200; // the old menus fading
const SKELETON_AFTER = 150; // then nothing until the placeholders show, if still waiting
let switching = null; // the switch under way, aborted by the next
let fading = null; // the old menus' fade-out, which holds them invisible until the new fade in
const versionOf = (doc) => new URL(doc.querySelector('script[src*="/static/app.js"]')?.src || '/', location.href).searchParams.get('v');

async function switchDay(href, push, failed = () => {}, keep = false) {
  const place = keep ? rememberPlace() : null;
  switching?.abort();
  const controller = new AbortController();
  switching = controller;
  const current = () => switching === controller;
  const giveUp = setTimeout(() => controller.abort(), SWITCH_WAIT);
  // From where the menus are now: a switch just before may have left them half faded.
  const from = getComputedStyle(grid).opacity;
  fading?.cancel();
  const fade = grid.animate([{ opacity: from }, { opacity: 0 }], { duration: FADE_OUT, fill: 'forwards' });
  fading = fade;
  const faded = new Promise((resolve) => setTimeout(resolve, FADE_OUT));
  const slow = keep ? null : setTimeout(() => {
    root.classList.add('loading', 'waiting');
    window.scrollTo(0, 0);
  }, FADE_OUT + SKELETON_AFTER);
  // A newer switch, or giving up, stops this one's timers.
  controller.signal.addEventListener('abort', () => {
    clearTimeout(giveUp);
    clearTimeout(slow);
  });
  let html = '';
  let url = href;
  try {
    // Offline, sw.js answers with the saved copy without asking the server (see checkedPage).
    const headers = { 'X-Mensaplan-Page': '1', ...(offlineNow() && { 'X-Mensaplan-Offline': '1' }) };
    const response = await fetch(href, { headers, signal: controller.signal });
    if (!response.ok) throw new Error(`status ${response.status}`);
    // Offline, sw.js answers a day it hasn't saved with the first saved one instead; here
    // that counts as the day not coming, so the menus shown stay.
    const asked = new URL(href, location.href).searchParams.get('day');
    if (response.redirected && asked && new URL(response.url).searchParams.get('day') !== asked) throw new Error('not saved');
    url = response.url;
    html = await response.text();
  } catch {
    if (!current()) return; // a newer switch took over
    switching = null;
    clearTimeout(giveUp);
    clearTimeout(slow);
    fade.cancel();
    fading = null;
    root.classList.remove('loading', 'waiting');
    failed();
    return;
  }
  clearTimeout(giveUp);
  if (!current()) return;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (versionOf(doc) !== versionOf(document)) {
    clearTimeout(slow);
    location.assign(url);
    return;
  }
  preloadPhotos(doc);
  await faded;
  if (!current()) return;
  if (push) {
    const address = new URL(url);
    history.pushState(null, '', address.pathname + address.search);
  }
  // The new day goes in while the menus are invisible: faded out, or behind the
  // placeholders. Those are taken away for that moment, as hidden, the cards would measure
  // 0px and all land in the first column (see placeCards); nothing is drawn in between.
  const waiting = root.matches('.loading.waiting'); // boot.js may have left "waiting" alone
  root.classList.remove('loading', 'waiting');
  showDay(doc, keep);
  if (place) await restorePlace(place);
  if (!current()) return;
  const photos = firstPhotos();
  if (waiting) root.classList.add('loading', 'waiting');
  if (photos.length) {
    await photosSettled(photos);
    if (!current()) return;
  }
  switching = null;
  clearTimeout(slow);
  root.classList.remove('loading', 'waiting');
  placeCards(); // if anything changed while hidden
  fade.cancel();
  fading = null;
  fadeInMenus();
}

// The menus fade in where the placeholders were, without moving, so nothing jumps.
function fadeInMenus() {
  if (!reduceMotion.matches) grid.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: 'ease-out' });
}

// preloadPhotos starts loading the photos a new day will likely show first, while the old
// menus fade out: those of the canteens at the top now (most days have the same canteens),
// the first few of the meal shown. Which ones really are on the first screen is known once
// the day is shown (firstPhotos), and by then most of them are there.
const PRELOAD_CANTEENS = 2; // per column
const PRELOAD_PHOTOS = 6; // per canteen
let preloaded = []; // kept, so they aren't thrown away before the day shows
function preloadPhotos(doc) {
  const ranked = rankCards().filter((card) => !card.hidden).map((card) => card.dataset.id);
  const rank = (card) => (ranked.includes(card.dataset.id) ? ranked.indexOf(card.dataset.id) : ranked.length);
  preloaded = [...doc.querySelectorAll('#canteens > .canteen')]
    .sort((a, b) => rank(a) - rank(b) || a.dataset.order - b.dataset.order)
    .slice(0, columnCount() * PRELOAD_CANTEENS)
    .flatMap((card) => [...card.querySelectorAll(`.dishes[data-meal="${state.meal}"] .thumb`)].slice(0, PRELOAD_PHOTOS))
    .map((thumb) => {
      const img = new Image();
      img.src = thumb.getAttribute('src');
      img.decode().catch(() => { /* failed: dropped once shown, see dropPhoto */ });
      return img;
    });
}

// The menus are shown only once the photos on the first screen (and a little below) have
// loaded, or failed and been removed (see dropPhoto), so no photo pops in or leaves a gap as
// the visitor looks. firstPhotos needs the menus laid out; photosSettled waits for the
// photos, at most SETTLE_WAIT (a bit longer than sw.js waits for a photo it hasn't saved).
const SETTLE_WAIT = 3500;
function firstPhotos() {
  const below = innerHeight * 1.5;
  return [...grid.querySelectorAll('.thumb')]
    .filter((img) => !img.complete && img.offsetParent && img.getBoundingClientRect().top < below);
}
function photosSettled(imgs) {
  const each = imgs.map((img) => new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
    img.loading = 'eager'; // a lazy photo doesn't load while the menus are hidden
    if (img.complete) resolve();
  }));
  return Promise.race([Promise.all(each), new Promise((resolve) => setTimeout(resolve, SETTLE_WAIT))]);
}

// showDay puts the day of doc, a page from the server or sw.js, in place of the one shown.
// With keep, it is newer menus of the same day: the meal shown and the scrolling stay.
function showDay(doc, keep = false) {
  showPhotos(doc);
  showAroundMenus(doc);
  grid.replaceChildren(...doc.getElementById('canteens').children);
  cards = [...grid.querySelectorAll('.canteen')];
  isToday = body.dataset.date === zurichDate();
  searchText = buildSearchText();
  if (!keep) {
    state.meal = firstMeal();
    showMealLabel();
    if (new URLSearchParams(location.search).has('meal')) mealOnLinks();
  }
  showLanguage(); // the new elements' attributes
  if (!keep) {
    window.scrollTo(0, 0);
    setShift(0);
  }
  lastLayout = ''; // new cards: setUpMenus lays them out (see apply)
  setUpMenus();
  markCalendar();
  showOtherDay();
  if (!checkSaved()) saveDays();
}

// showAroundMenus puts in what goes with the day of doc besides its menus: the notes above
// them, the days in the picker, the day it names and the time of the last refresh.
function showAroundMenus(doc) {
  // The day, and for a saved copy when it was saved and which days are saved (see sw.js).
  for (const key of ['date', 'saved', 'savedDays']) {
    if (doc.body.dataset[key] === undefined) delete body.dataset[key];
    else body.dataset[key] = doc.body.dataset[key];
  }
  // The server's note ("No menus for Saturday …") and the notes this script wrote for the
  // day before.
  for (const note of document.querySelectorAll('main > p.notice:not([id])')) note.remove();
  offlineNotice.after(...doc.querySelectorAll('main > p.notice:not([id])'));
  // Offline, the notice stays, with the time of the menus now shown.
  if (!body.dataset.saved) shownAt = Date.now();
  if (connection === 'offline') showOffline();
  else offlineNotice.hidden = true;
  const days = document.querySelector('.day-list');
  const newDays = doc.querySelector('.day-list');
  if (days && newDays) replaceAnimated(days, newDays);
  document.getElementById('when-day').replaceWith(doc.getElementById('when-day'));
  document.querySelector('.footer-inner > span').replaceWith(doc.querySelector('.footer-inner > span'));
  dayLinks = [...document.querySelectorAll('[data-day-link]')];
}

// replaceAnimated puts to in from's place, going on with from's running animations: the days
// in the picker, still closing, fade out with the rest instead of showing at once.
// Its animations are looked up among the picker's own (morph), which is quicker than asking
// the element.
function replaceAnimated(from, to) {
  const running = morph.filter((animation) => animation.effect?.target === from && animation.playState === 'running');
  from.replaceWith(to);
  for (const animation of running) {
    const copy = to.animate(animation.effect.getKeyframes(), animation.effect.getTiming());
    copy.currentTime = animation.currentTime;
    const i = morph.indexOf(animation);
    if (i >= 0) morph[i] = copy; // cancelled with the others by the next showPicker
  }
}

// Another day than today, while today has menus: "Back to today" shows (see .today-dock in
// app.css). Checked again for each day and each minute, as today changes at midnight.
const backToday = document.getElementById('back-today');
const todayLink = () => dayLinks.find((link) => dayOf(link) === zurichDate());
function showOtherDay() {
  const other = body.dataset.date !== zurichDate() && todayLink() !== undefined;
  root.toggleAttribute('data-other-day', other);
  backToday.tabIndex = other ? 0 : -1;
}
backToday.addEventListener('click', () => {
  const link = todayLink();
  if (link) pickDay(link);
});

// Back and forward go through the days switched to, the same way.
history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => switchDay(location.href, false));
