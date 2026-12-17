// ---------- the day and meal picker ----------

const whenButton = document.getElementById('when');
const whenPanel = document.getElementById('when-panel');

// The button grows into the panel: the panel's outline opens from the button's to its own,
// while the button's label fades out and the calendar fades in. Closing runs it backwards.
// The panel then takes the focus itself, not its first button (see openSheet). The promise
// settles once it is all the way open or closed.
let morph = [];
const pickerOpen = () => whenButton.getAttribute('aria-expanded') === 'true';
function showPicker(open, refocus = false) {
  for (const animation of morph) animation.cancel();
  morph = [];
  whenButton.setAttribute('aria-expanded', String(open));
  if (open) {
    markOfflineDays();
    markUnmatchedDays();
    askDayMenus();
  }
  whenButton.classList.remove('morphed');
  whenPanel.hidden = false;
  const done = () => {
    whenPanel.hidden = !open;
    whenButton.classList.toggle('morphed', open);
    if (open) whenPanel.focus({ preventScroll: true });
    else if (refocus) whenButton.focus();
  };
  if (reduceMotion.matches) {
    done();
    return Promise.resolve();
  }
  const panel = whenPanel.getBoundingClientRect();
  const button = whenButton.getBoundingClientRect();
  const small = `inset(${panel.height - button.height}px 0px 0px ${panel.width - button.width}px round ${button.height / 2}px)`;
  const big = `inset(0px 0px 0px 0px round ${getComputedStyle(whenPanel).borderTopLeftRadius})`;
  const timing = { duration: 340, easing: 'cubic-bezier(0.2, 0, 0, 1)' }; // as slow closing as opening
  const fadeIn = [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }];
  const fadeOut = [{ opacity: 1 }, { opacity: 0, offset: 0.3 }, { opacity: 0 }];
  morph = [
    whenPanel.animate({ clipPath: open ? [small, big] : [big, small] }, timing),
    // Closing, the label comes back once the outline is nearly the button's again.
    whenButton.animate(open ? fadeOut : [{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], timing),
    ...[...whenPanel.children].map((child) => child.animate(open ? fadeIn : fadeOut, timing)),
  ];
  return morph[0].finished.then(done, () => { /* cancelled by the next showPicker */ });
}

function showMealLabel() {
  for (const label of document.querySelectorAll('[data-meal-label]')) label.hidden = label.dataset.mealLabel !== state.meal;
}

function setMeal(meal) {
  state.meal = meal;
  showMealLabel();
  mealOnLinks();
  apply();
}

// Switching day keeps the meal.
function mealOnLinks() {
  for (const link of document.querySelectorAll('[data-day-link]')) {
    const url = new URL(link.href);
    url.searchParams.set('meal', state.meal);
    link.href = url.pathname + url.search;
  }
}

whenButton.addEventListener('click', () => showPicker(!pickerOpen()));
// Touching or clicking anywhere else, or scrolling the page, closes it too. A press rather than
// a click: iPhones send no click for a tap on text or empty space.
document.addEventListener('pointerdown', (e) => {
  if (pickerOpen() && !e.target.closest('.when')) showPicker(false);
});
window.addEventListener('scroll', () => {
  if (pickerOpen()) showPicker(false);
}, { passive: true });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pickerOpen()) showPicker(false, true);
});
// Picking a meal or a day closes the picker.
for (const button of document.querySelectorAll('[data-meal-button]')) {
  button.addEventListener('click', () => {
    setMeal(button.dataset.mealButton);
    showPicker(false);
  });
}

// Picking another day: the picker closes, and the day is switched in place (switchDay). One
// listener for all days, as switching replaces them.
whenPanel.addEventListener('click', (e) => {
  const link = e.target.closest('[data-day-link]');
  if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab
  e.preventDefault();
  pickDay(link);
});

function pickDay(link) {
  if (link.classList.contains('unsaved')) return;
  if (link.getAttribute('aria-current') === 'page') {
    if (pickerOpen()) showPicker(false);
    return;
  }
  reachable(link).then((ok) => {
    if (ok) openDay(link);
    else offerDay(link, false);
  });
}

function openDay(link) {
  if (pickerOpen()) showPicker(false);
  // The button names the picked day at once, in both languages like the server's both()
  // (lang.go). Should the day not come, the button and the calendar go back.
  const whenDay = document.getElementById('when-day');
  const label = [...whenDay.childNodes];
  const current = document.querySelector('.cal [aria-current="page"]');
  const { shortEn: en, shortDe: de } = link.dataset;
  if (mode()) whenDay.replaceChildren(link.parentElement.dataset.date);
  else whenDay.replaceChildren(...(en === de ? [en] : [['en', en], ['de', de]].map(([lang, text]) =>
    Object.assign(document.createElement('span'), { lang, textContent: text }))));
  current?.removeAttribute('aria-current');
  link.setAttribute('aria-current', 'page');
  switchDay(link.href, true, () => {
    whenDay.replaceChildren(...label);
    link.removeAttribute('aria-current');
    current?.setAttribute('aria-current', 'page');
    offerDay(link, false);
  });
}
