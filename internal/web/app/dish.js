// ---------- opening a dish ----------
//
// Only one dish is open at a time. Opening one closes the open one; both change height
// smoothly while the page scrolls so the opened dish ends up in the middle of the screen.
// If the dish has a photo, its large version grows out of the thumbnail.

const DURATION = 320;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
let animating = false;

// Loads and decodes the large photo; resolves true when it is ready to show, false if it
// fails or is too slow. Decoding first keeps it from stalling the first frames of the animation.
function loadPhoto(details, wait) {
  const photo = details.querySelector('.photo');
  if (!photo || !details.querySelector('.thumb')) return Promise.resolve(false);
  photo.src ||= photo.dataset.src;
  return new Promise((resolve) => {
    photo.decode().then(() => resolve(true), () => resolve(false));
    if (wait) setTimeout(() => resolve(false), wait);
  });
}

function setExpanded(details, on) {
  details.classList.toggle('expanded', on);
  const photo = details.querySelector('.photo');
  if (photo) photo.hidden = !on;
}

// The large photo starts at the thumbnail's place and size and grows into its own.
// Only the transform is animated, so the browser can run it off the main thread, which is
// busy changing the dish's height and scrolling (rounded corners would keep it there).
function growPhoto(details, from) {
  const photo = details.querySelector('.photo');
  if (!photo || !from || reduceMotion.matches) return;
  const to = photo.getBoundingClientRect();
  photo.style.transformOrigin = 'top left';
  photo.animate([
    { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
    { transform: 'none' },
  ], { duration: DURATION, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' });
}

// Where to scroll so that el sits in the middle of the area below the top bar; an element
// taller than that area starts right below the bar instead. The bar counts only while shown.
function centredScroll(el) {
  const top = Math.max(0, topbar.getBoundingClientRect().bottom);
  const rect = el.getBoundingClientRect();
  const room = window.innerHeight - top;
  const offset = rect.height > room - 16 ? top + 8 : top + (room - rect.height) / 2;
  const max = document.documentElement.scrollHeight - window.innerHeight;
  return Math.max(0, Math.min(max, window.scrollY + rect.top - offset));
}

// Touching or scrolling during the animation hands the scrolling back to the user.
let userScrolled = false;
for (const type of ['touchstart', 'wheel']) {
  window.addEventListener(type, () => { userScrolled = true; }, { passive: true });
}

// A dish opens once its large photo is ready, so the photo grows out of the thumbnail as the
// dish opens, waiting at most OPEN_WAIT; meanwhile its thumbnail pulses (see app.css), so the
// tap shows it was noticed. A photo that takes longer grows in once it is there (growLate).
// Closing runs the opening backwards: the dish shows its closed row again at once, the large
// photo shrinks back into the thumbnail and the details fade while the dish shrinks.
const OPEN_WAIT = 1000;
const PULSE_AFTER = 150; // a photo that is quicker than this doesn't pulse first

async function toggleDish(details) {
  if (animating) return;
  animating = true; // also while waiting for the photo: a second tap waits for the first
  const opening = details.open ? null : details;
  const closing = details.open ? details : grid.querySelector('details[open]');
  let photoReady = false;
  if (opening) {
    const row = opening.querySelector('.dish-row');
    const pulse = setTimeout(() => row.classList.add('loading-photo'), PULSE_AFTER);
    photoReady = await loadPhoto(opening, OPEN_WAIT);
    clearTimeout(pulse);
    row.classList.remove('loading-photo');
  }
  const thumbRect = opening?.querySelector('.thumb')?.getBoundingClientRect();
  userScrolled = false;

  const dishes = [opening, closing].filter(Boolean);
  const startHeight = new Map(dishes.map((d) => [d, d.offsetHeight]));
  const anchor = opening?.closest('.dish');
  const scrollStart = window.scrollY;
  const closingExpanded = closing?.classList.contains('expanded');
  const photoRect = closingExpanded ? closing.querySelector('.photo').getBoundingClientRect() : null;
  const detailTop = closing?.querySelector('.dish-detail')?.getBoundingClientRect().top;
  const texts = closingExpanded
    ? [...closing.querySelectorAll('.dish-row > .dish-name, .dish-row > .price, .dish-row > .dish-desc')].map((el) => [el, el.getBoundingClientRect()])
    : [];

  // Lay out the end state, measure it, then go back to the start and animate in between.
  if (closing) {
    closing.open = false;
    setExpanded(closing, false);
  }
  if (opening) {
    addDetail(opening);
    addSummary(opening);
    opening.open = true;
    setExpanded(opening, photoReady);
  }
  const endHeight = new Map(dishes.map((d) => [d, d.offsetHeight]));
  const target = anchor ? Math.round(centredScroll(anchor)) : window.scrollY;

  const finish = () => {
    for (const d of dishes) {
      d.style.height = '';
      d.style.clipPath = '';
    }
    animating = false;
    // A photo that took longer than the wait above grows in when it arrives.
    if (opening && !photoReady) loadPhoto(opening, 0).then((ok) => { if (ok) growLate(opening); });
  };

  if (reduceMotion.matches) {
    window.scrollTo(0, target);
    finish();
    return;
  }

  // Back to the start heights before the closing dish is measured below: with the opening
  // one at its end height, a dish below it would be measured that much lower.
  for (const d of dishes) {
    // Clip only at the top and bottom: the large photo reaches past the dish's sides to
    // the card's edges, and cutting those off would make it jump wider at the end.
    d.style.clipPath = 'inset(0 -20px)';
    d.style.height = `${startHeight.get(d)}px`;
  }
  let fades = [];
  let ghost = null;
  if (closing) {
    // The closing dish shows its closed row at once (the description already cut to two
    // lines, see app.css). Its details stay where they were, below the large photo, and fade
    // out as the dish shrinks over them. The large photo, a copy of it on top, shrinks back
    // into the thumbnail.
    closing.open = true;
    closing.classList.add('closing');
    fades = [...closing.querySelectorAll('.dish-detail')].map((part) => {
      const stay = `translateY(${detailTop - part.getBoundingClientRect().top}px)`;
      return part.animate([{ opacity: 1, transform: stay }, { opacity: 0, transform: stay }], { duration: DURATION * 0.6, fill: 'forwards' });
    });
    if (photoRect) ghost = shrinkPhoto(closing, photoRect);
    // Its name, price and description glide from below the large photo to beside the
    // thumbnail as the photo shrinks, rather than being there at once.
    for (const [el, from] of texts) {
      const to = el.getBoundingClientRect();
      el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }],
        { duration: DURATION, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' });
    }
  }
  if (opening && photoReady) growPhoto(opening, thumbRect);

  const start = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - start) / DURATION);
    const e = ease(p);
    for (const d of dishes) {
      d.style.height = `${Math.round(startHeight.get(d) + (endHeight.get(d) - startHeight.get(d)) * e)}px`;
    }
    // Scroll along the same curve as the heights change, so the opened dish glides to the
    // centre. The scroll position is computed, never measured: on iPhones the page reports
    // its position a frame late, and correcting by measurement made the page shake.
    if (anchor && !userScrolled) {
      window.scrollTo(0, Math.round(scrollStart + (target - scrollStart) * e));
    }
    if (p < 1) {
      requestAnimationFrame(step);
      return;
    }
    if (closing) {
      closing.open = false;
      closing.classList.remove('closing');
      closing.style.position = '';
      ghost?.remove();
      for (const fade of fades) fade.cancel();
    }
    finish();
  };
  requestAnimationFrame(step);
}

// shrinkPhoto puts a copy of a closing dish's large photo where the photo was (from, measured
// before the dish showed its closed row) and shrinks it into the thumbnail, fading out at the
// very end, so the thumbnail takes over. It returns the copy, for toggleDish to remove.
function shrinkPhoto(details, from) {
  const thumb = details.querySelector('.thumb');
  const photo = details.querySelector('.photo');
  if (!thumb || !photo) return null;
  const box = details.getBoundingClientRect();
  const ghost = photo.cloneNode();
  ghost.hidden = false;
  ghost.removeAttribute('class');
  Object.assign(ghost.style, {
    position: 'absolute', left: `${from.left - box.left}px`, top: `${from.top - box.top}px`,
    width: `${from.width}px`, height: `${from.height}px`, maxWidth: 'none', transformOrigin: 'top left', pointerEvents: 'none',
  });
  details.style.position = 'relative';
  details.append(ghost);
  const to = thumb.getBoundingClientRect();
  const end = `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`;
  ghost.animate([
    { transform: 'none', opacity: 1 },
    { transform: end, opacity: 1, offset: 0.85 },
    { transform: end, opacity: 0 },
  ], { duration: DURATION, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', fill: 'forwards' });
  return ghost;
}

// growLate shows a large photo that came after its dish opened: the dish grows to its new
// height while the photo grows out of the thumbnail, as on opening, instead of the photo
// popping in. A dish opening or closing meanwhile just gets the photo.
function growLate(details) {
  if (!details.open) return;
  const from = details.querySelector('.thumb')?.getBoundingClientRect();
  const before = details.offsetHeight;
  setExpanded(details, true);
  if (animating || !from || reduceMotion.matches) return;
  const after = details.offsetHeight;
  animating = true;
  details.style.clipPath = 'inset(0 -20px)';
  growPhoto(details, from);
  details.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: DURATION, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' })
    .finished.catch(() => {}).finally(() => {
      details.style.clipPath = '';
      animating = false;
    });
}

// The large photo starts loading when a closed dish is first touched, not when the touch
// ends, so it is more often ready when the dish opens. A touch that turns into scrolling
// cancels the download, so scrolling past dishes doesn't download their photos.
grid.addEventListener('pointerdown', (e) => {
  const details = e.target.closest('.dish summary')?.parentElement;
  const photo = details?.querySelector('.photo');
  if (!photo || details.open || photo.getAttribute('src')) return;
  photo.src = photo.dataset.src;
  const touch = new AbortController();
  details.addEventListener('pointercancel', () => {
    touch.abort();
    if (!photo.complete && !details.open) photo.removeAttribute('src');
  }, { signal: touch.signal });
  details.addEventListener('pointerup', () => touch.abort(), { signal: touch.signal });
});

grid.addEventListener('click', (e) => {
  const summary = e.target.closest('.dish summary');
  if (!summary) return;
  e.preventDefault(); // the browser would open it instantly; toggleDish animates instead
  if (settings.openAll === true) return; // every dish is open already
  toggleDish(summary.parentElement);
});

// With the "Expanded dishes" setting on, every dish is open, with its details and its large
// photo. The photos load lazily, as they come near the screen, rather than all at once; a
// dish shows its thumbnail until its photo is there, and keeps it if the photo fails.
function openAll(on) {
  root.toggleAttribute('data-open-all', on);
  for (const details of grid.querySelectorAll('.dish details')) {
    if (on) {
      openFully(details);
      continue;
    }
    details.open = false;
    setExpanded(details, false);
  }
}

function openFully(details) {
  addDetail(details);
  addSummary(details);
  details.open = true;
  const photo = details.querySelector('.photo');
  if (!photo || !details.querySelector('.thumb')) return;
  photo.loading = 'lazy';
  photo.src ||= photo.dataset.src;
  if (photo.complete && photo.naturalWidth > 0) {
    setExpanded(details, true);
    return;
  }
  // A hidden image never comes near the screen, so it is shown at once and loads in place;
  // until it has, the thumbnail stays.
  photo.hidden = false;
  photo.addEventListener('load', () => { if (details.open) setExpanded(details, true); }, { once: true });
  photo.addEventListener('error', () => setExpanded(details, false), { once: true });
}

// A dish's details (allergens, nutrition, its buttons) are in the page as a <template>, so
// the browser doesn't build them for every dish up front. They are built the first time the
// dish opens.
function addDetail(details) {
  const template = details.querySelector(':scope > template.detail');
  if (!template) return;
  const detail = template.content.cloneNode(true);
  detail.querySelector('[data-star]').setAttribute('aria-pressed', String(details.closest('.dish').hasAttribute('data-starred')));
  template.replaceWith(detail);
}
