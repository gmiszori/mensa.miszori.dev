// ---------- moving things, animated ----------

// flip runs change(), which reorders elements, and lets each of them glide from its old
// place to its new one (the "FLIP" technique: First, Last, Invert, Play).
// A dish is measured relative to its canteen, which may be moving itself.
// anchor, if given, is what the visitor tapped: the page scrolls with it, so it stays where it
// was on screen while the rest moves around it.
function flip(elements, change, anchor) {
  const where = (el) => {
    const r = el.getBoundingClientRect();
    if (!el.closest('.dishes')) return r;
    const card = el.closest('.canteen').getBoundingClientRect();
    return { left: r.left - card.left, top: r.top - card.top };
  };
  const before = new Map(elements.map((el) => [el, where(el)]));
  const anchorTop = anchor?.getBoundingClientRect().top;
  change();
  if (anchor) window.scrollBy({ top: anchor.getBoundingClientRect().top - anchorTop, behavior: 'instant' });
  if (reduceMotion.matches) return;
  for (const [el, old] of before) {
    const now = where(el);
    const dx = old.left - now.left;
    const dy = old.top - now.top;
    if (dx === 0 && dy === 0) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: 400, easing: 'cubic-bezier(0.2, 0, 0, 1)',
    });
  }
}

// Dishes within the budget first, then the "Over budget" label and the others. In each part
// starred dishes first, otherwise in the source's order (data-order).
function sortDishes(list) {
  const order = [...dishesOf(list)].sort((a, b) =>
    (Number(overBudget(a)) - Number(overBudget(b)))
    || (Number(b.hasAttribute('data-starred')) - Number(a.hasAttribute('data-starred')))
    || (a.dataset.order - b.dataset.order));
  const label = list.querySelector(':scope > .over-budget');
  const firstOver = order.findIndex(overBudget);
  if (firstOver < 0) order.push(label);
  else order.splice(firstOver, 0, label);
  list.append(...order);
}
const sortAllDishes = () => { for (const list of document.querySelectorAll('.dishes')) sortDishes(list); };

const isFavourite = (card) => card.querySelector('[data-favourite]').getAttribute('aria-pressed') === 'true';
const starredCount = (card) => card.querySelectorAll(`.dishes[data-meal="${state.meal}"] .dish[data-starred]`).length;

// Favourite canteens first, then the others. Sorted by distance, each part has the nearest
// first. Otherwise favourites with more starred dishes in this meal come before the others,
// and the rest is in the catalog's order.
function rankCards() {
  const near = settings.near === true && here;
  return [...cards].sort((a, b) => {
    const fa = isFavourite(a);
    const fb = isFavourite(b);
    if (fa !== fb) return fa ? -1 : 1;
    if (near) return distance(a) - distance(b);
    return (fa ? starredCount(b) - starredCount(a) : 0) || (a.dataset.order - b.dataset.order);
  });
}

// On wide screens the canteens are laid out in columns, as many as app.css's --columns says
// for the window's width, each card going to the shortest one, so there are no gaps under
// short cards. The layout is only redone when the order, what is shown or the number of
// columns changes, so opening a dish never makes a canteen jump to another column.
// The number of columns depends only on the window's width, so it is read again only when
// that changes: reading it right after the menus changed would make the browser work out
// the page's styles just for that.
const columnCount = () => Math.max(1, parseInt(getComputedStyle(grid).getPropertyValue('--columns'), 10) || 1);
let lastLayout = '';
let columnsNow = columnCount();
// The browser lays the page out once, when the cards are measured: they are all put into the
// first column and measured together, then shared out, rather than measured one at a time,
// which would make the browser lay the page out again for every card.
function placeCards() {
  // Hidden (while the page loads or a day switches, see html.loading in app.css), the cards
  // can't be measured: laid out then, they would all land in the first column. They are laid
  // out once shown. The class is checked rather than the grid, as asking the grid whether it
  // shows would make the browser lay out the page right away.
  if (root.classList.contains('loading')) {
    lastLayout = '';
    return;
  }
  const order = rankCards();
  const visibleDishes = (card) => card.querySelectorAll(`.dishes[data-meal="${state.meal}"] > .dish:not([hidden])`).length;
  const layout = `${columnsNow}|${order.map((c) => (c.hidden ? '-' : `${c.dataset.id}:${visibleDishes(c)}`)).join(',')}`;
  if (layout === lastLayout) return;
  lastLayout = layout;
  const focused = document.activeElement; // moving an element takes the focus away
  if (columnsNow === 1) {
    grid.replaceChildren(...order);
  } else {
    const columns = Array.from({ length: columnsNow }, () => Object.assign(document.createElement('div'), { className: 'column' }));
    columns[0].append(...order); // all columns are equally wide, so a card is as tall in any
    grid.replaceChildren(...columns);
    const cardHeights = order.map((card) => (card.hidden ? 0 : card.offsetHeight));
    const heights = columns.map(() => 0);
    order.forEach((card, n) => {
      const i = heights.indexOf(Math.min(...heights));
      if (i > 0) columns[i].append(card);
      heights[i] += cardHeights[n];
    });
  }
  if (focused && focused !== document.activeElement && grid.contains(focused)) focused.focus({ preventScroll: true });
}
// Phones resize the window while scrolling (the address bar), so only a change in the number
// of columns lays the cards out again.
window.addEventListener('resize', () => {
  const columns = columnCount();
  if (columns === columnsNow) return;
  columnsNow = columns;
  placeCards();
});
document.fonts?.ready.then(() => { lastLayout = ''; placeCards(); });

// markStarred shows the given dishes as starred or not; the button's text follows by CSS.
function markStarred(dishes) {
  for (const dish of dishes) {
    const on = isStarred(dish);
    dish.toggleAttribute('data-starred', on);
    // Only dishes opened before have the button (see addDetail).
    dish.querySelector('[data-star]')?.setAttribute('aria-pressed', String(on));
  }
}

// The list of starred dishes in the settings sheet, each a row that unstars it.
function showStarredList() {
  const group = document.querySelector('[data-setting="star"]');
  group.querySelectorAll('button').forEach((row) => row.remove());
  for (const name of settings.star) {
    const row = Object.assign(document.createElement('button'), { className: 'choice', type: 'button', value: name });
    const label = Object.assign(document.createElement('span'), { textContent: name });
    label.dataset.dishName = ''; // see nerdText
    row.append(label, Object.assign(document.createElement('span'), { className: 'remove-mark', textContent: '✕' }));
    group.append(row);
  }
  group.querySelector('[data-none]').hidden = settings.star.length > 0;
  showSummaries();
}

// The rows that open a list of choices show what is chosen: the names, in both languages,
// or for starred dishes how many there are.
function showSummaries() {
  for (const el of document.querySelectorAll('#settings [data-summary]')) {
    const key = el.dataset.summary;
    if (key === 'star') {
      if (settings.star.length > 0) el.textContent = String(settings.star.length);
      else setText(el, 'none');
      continue;
    }
    const chosen = [...document.querySelectorAll(`#settings [data-setting="${key}"] button[aria-pressed="true"]`)];
    if (chosen.length === 0) {
      setText(el, key === 'campuses' ? 'dietAll' : 'none'); // no campus chosen means all
      continue;
    }
    el.replaceChildren(...['en', 'de'].map((lang) => Object.assign(document.createElement('span'), {
      lang, textContent: chosen.map((b) => shownText(b, lang)).join(', '),
    })));
  }
}

// name is one of the dish's names; keys are all its names, so unstarring removes the entry
// whichever language it was starred in. anchor is the dish tapped, if any (see flip).
function setStarred(name, on, keys = [starKey(name)], anchor = undefined) {
  settings.star = settings.star.filter((n) => !keys.includes(starKey(n)));
  if (on) settings.star.unshift(name);
  saveSettings();
  // Every copy of this dish on the page (it may be served in several canteens) moves.
  const dishes = [...document.querySelectorAll('.dish')].filter((d) => dishKeys(d).some((k) => keys.includes(k)));
  const lists = new Set(dishes.map((d) => d.parentElement));
  flip([...cards, ...[...lists].flatMap((list) => [...list.children])], () => {
    markStarred(dishes);
    for (const list of lists) sortDishes(list);
    apply(); // also moves canteens whose number of starred dishes changed
  }, anchor);
  showStarredList();
}
