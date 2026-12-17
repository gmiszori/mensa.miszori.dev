// ---------- the top bar ----------
//
// The bar follows the page: scrolling down pushes it up and out of the screen by as much as
// the page moves, scrolling up pulls it back in the same way. Where the scrolling stops, it
// stays, partly out if need be. It is all the way in at the top of the page and while the
// search has the keyboard, and keeps still while a dish opens (that scrolls the page itself).

const clampedY = () => {
  // The bounce past either end on iPhones scrolls too; it counts as being at that end.
  const max = document.documentElement.scrollHeight - window.innerHeight;
  return Math.min(Math.max(window.scrollY, 0), Math.max(max, 0));
};
let lastY = clampedY();
let shift = 0; // how far the bar is pushed up, from 0 to its height

// Moves the bar, and tells what sticks under it how much of the window's top it still
// covers (--bar-offset, see app.css). Whole pixels, so its edge and what sticks under it
// meet without a gap.
//
// The bar's height is kept in barHeight, updated whenever it changes, rather than measured
// each time: measuring right after the menus changed (a day switched in) would make the
// browser lay out the page just for that.
let barHeight = topbar.offsetHeight;
function setShift(px) {
  shift = px; // exact, so slow scrolling adds up
  const drawn = Math.round(px);
  topbar.style.transform = drawn > 0 ? `translateY(${-drawn}px)` : '';
  root.style.setProperty('--bar-offset', `${barHeight - drawn}px`);
}

window.addEventListener('scroll', () => {
  const y = clampedY();
  const dy = y - lastY;
  lastY = y;
  if (animating) return;
  if (document.activeElement === searchInput) {
    setShift(0);
    return;
  }
  // Never further out than the page has scrolled, so it is all the way in at the top.
  const h = barHeight;
  setShift(Math.min(Math.max(shift + dy, 0), h, y));
}, { passive: true });

new ResizeObserver(([entry]) => {
  barHeight = Math.round(entry.borderBoxSize?.[0]?.blockSize ?? topbar.offsetHeight);
  setShift(Math.min(shift, barHeight));
}).observe(topbar, { box: 'border-box' }); // its whole height, padding included

// The day picker shows today with a dot and the days before it greyed out, by the visitor's
// clock, so a page saved days ago still shows them right.
function markCalendar() {
  const today = zurichDate();
  for (const cell of document.querySelectorAll('.cal td[data-date]')) {
    cell.classList.toggle('today', cell.dataset.date === today);
    cell.classList.toggle('past', cell.dataset.date < today);
  }
  markUnmatchedDays();
}
