// ---------- the settings sheet ----------
//
// Every setting takes effect immediately and is saved in this browser.

const dialog = document.getElementById('settings');
const sheetIsCentred = window.matchMedia('(min-width: 700px)'); // see dialog.sheet in app.css

// On phones a sheet slides up from the bottom; on wide screens it fades and grows in the
// middle. Closing plays the same backwards, from pulledBy pixels lower when the visitor
// pulled the sheet down to close it.
function animateSheet(sheet, opening, pulledBy = 0) {
  const hidden = sheetIsCentred.matches
    ? { opacity: 0, transform: 'scale(0.96)' }
    : { transform: 'translateY(100%)' };
  const shown = sheetIsCentred.matches ? { opacity: 1, transform: 'none' }
    : { transform: pulledBy ? `translateY(${pulledBy}px)` : 'none' };
  const options = { duration: opening ? 280 : 200, easing: opening ? 'cubic-bezier(0.2, 0, 0, 1)' : 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' };
  const frames = opening ? [hidden, shown] : [shown, hidden];
  const fade = opening ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
  const animations = [
    sheet.animate(frames, options),
    sheet.animate(fade, { ...options, pseudoElement: '::backdrop' }),
  ];
  // Resolves when both are done, then removes them so they don't hold their end state.
  return Promise.all(animations.map((a) => a.finished)).then(() => animations);
}

// The sheet itself takes the focus (see autofocus in page.html), not its first button: on
// iPhones that button would show the focus ring as if it had been chosen.
function openSheet(sheet) {
  sheet.showModal();
  if (document.activeElement !== sheet) sheet.focus({ preventScroll: true });
  if (reduceMotion.matches) return;
  animateSheet(sheet, true).then((animations) => animations.forEach((a) => a.cancel()));
}

const closingSheets = new Set();
async function closeSheet(sheet, pulledBy = 0) {
  if (closingSheets.has(sheet) || !sheet.open) return;
  closingSheets.add(sheet);
  const animations = reduceMotion.matches ? [] : await animateSheet(sheet, false, pulledBy);
  sheet.close();
  sheet.style.transform = '';
  animations.forEach((a) => a.cancel());
  closingSheets.delete(sheet);
}

// A sheet's close button, Escape and a tap outside it (on the dimmed page, which the browser
// reports as a tap on the sheet itself) close it with the same animation. The tap has to
// start outside too, so a drag from inside the sheet that ends outside doesn't close it.
function closesSheet(sheet, button) {
  button.addEventListener('click', () => closeSheet(sheet));
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeSheet(sheet);
  });
  const outside = (e) => {
    if (e.target !== sheet) return false;
    const box = sheet.getBoundingClientRect();
    return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
  };
  let startedOutside = false;
  sheet.addEventListener('pointerdown', (e) => { startedOutside = outside(e); });
  sheet.addEventListener('click', (e) => {
    if (startedOutside && outside(e)) closeSheet(sheet);
    startedOutside = false;
  });
}

// On phones a sheet also closes when pulled down from its top, like the system's own sheets.
// A pull that starts upwards scrolls the sheet as usual; a short slow pull springs back.
const PULL_START = 8;
function swipeCloses(sheet) {
  let startY = null;
  let startTime = 0;
  let pulled = 0;
  sheet.addEventListener('touchstart', (e) => {
    startY = null;
    if (sheetIsCentred.matches || e.touches.length !== 1 || sheet.scrollTop > 0) return;
    if (e.target.closest('input, select, textarea')) return;
    startY = e.touches[0].clientY;
    startTime = e.timeStamp;
    pulled = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (pulled === 0 && dy < 0) {
      startY = null;
      return;
    }
    // A tap's jitter is not a pull: the first PULL_START pixels pass as a tap.
    if (pulled === 0 && dy < PULL_START) return;
    e.preventDefault(); // instead of the sheet's own bounce
    pulled = Math.max(0, dy);
    sheet.style.transform = `translateY(${pulled}px)`;
  }, { passive: false });
  const end = (e) => {
    if (startY === null) return;
    startY = null;
    if (pulled === 0) return;
    const fast = pulled / Math.max(1, e.timeStamp - startTime) > 0.5; // px per ms
    if (pulled > 120 || (pulled > 40 && fast)) {
      closeSheet(sheet, pulled);
    } else {
      sheet.style.transform = '';
      if (!reduceMotion.matches) {
        sheet.animate([{ transform: `translateY(${pulled}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      }
    }
    pulled = 0;
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}

document.getElementById('open-settings').addEventListener('click', () => {
  openSheet(dialog);
  fitControls();
});
closesSheet(dialog, document.getElementById('close-settings'));
for (const button of dialog.querySelectorAll('.sheet-close:not(#close-settings)')) {
  button.addEventListener('click', () => closeSheet(dialog));
}
swipeCloses(dialog);

// The sheet's pages: a row opens its list of choices, the back button (or Escape) returns
// to the main page where it was left. The sheet keeps its height meanwhile, so a short list
// doesn't make it jump.
const mainPage = dialog.querySelector('.sheet-page[data-page="main"]');
let mainScroll = 0;
let openedFrom = null;
function showPage(name, from = null) {
  const page = dialog.querySelector(`.sheet-page[data-page="${name}"]`);
  const leaving = dialog.querySelector('.sheet-page:not([hidden])');
  if (!page || page === leaving) return;
  if (page !== mainPage) {
    mainScroll = dialog.scrollTop;
    openedFrom = from;
    dialog.style.minHeight = `${dialog.offsetHeight}px`;
  }
  leaving.hidden = true;
  page.hidden = false;
  if (page === mainPage) {
    dialog.style.minHeight = '';
    fitControls();
    dialog.scrollTop = mainScroll;
    openedFrom?.focus({ preventScroll: true });
  } else {
    dialog.scrollTop = 0;
    page.querySelector('.sheet-back').focus({ preventScroll: true });
  }
  if (!reduceMotion.matches) {
    const from = page === mainPage ? -24 : 24;
    page.animate([{ transform: `translateX(${from}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
  }
}
dialog.addEventListener('click', (e) => {
  const row = e.target.closest('[data-open-page]');
  if (row) showPage(row.dataset.openPage, row);
  else if (e.target.closest('.sheet-back')) showPage('main');
});
// Runs before closesSheet's listener: a capturing listener on the target itself comes first.
dialog.addEventListener('cancel', (e) => {
  if (!mainPage.hidden) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  showPage('main');
}, { capture: true });
// The sheet opens on its main page again.
dialog.addEventListener('close', () => {
  if (!mainPage.hidden) return;
  for (const page of dialog.querySelectorAll('.sheet-page')) page.hidden = page !== mainPage;
  dialog.style.minHeight = '';
  dialog.scrollTop = mainScroll;
});

function showPrices(dishes = document.querySelectorAll('.dish')) {
  const group = priceGroup();
  for (const dish of dishes) {
    dish.querySelector('.price-value').textContent = dish.dataset[group];
  }
}
