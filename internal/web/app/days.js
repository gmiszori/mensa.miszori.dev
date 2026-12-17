// ---------- days without a match ----------
//
// A day on which nothing matches the visitor's filters is shown paler in the picker, halfway to
// the days without menus. It can still be picked. The filters are those of apply: whatever
// would leave the day's page empty. What the other days serve comes from the pages sw.js saved
// (see menusIn there), so it costs no request; a day not saved yet stays as it is.

const dayMenus = {}; // day -> { saved, canteens }, as sw.js last answered

// askDayMenus fetches the menus of the days saved since the last time.
const DAY_MENUS_DELAY = 4000; // after the start, once the first days are saved
function askDayMenus() {
  const known = Object.fromEntries(Object.entries(dayMenus).map(([day, { saved }]) => [day, saved]));
  askWorker({ menus: known }).then((newer) => {
    Object.assign(dayMenus, newer);
    markUnmatchedDays();
  });
}

// The meal a day opens with: the one in its link, else as firstMeal decides.
function mealOfDay(link, canteens) {
  const asked = new URL(link.href).searchParams.get('meal');
  return asked || usualMeal(dayOf(link) === zurichDate(), canteens.some((canteen) => canteen.dinner.length > 0));
}

function dayMatches(day, canteens, meal) {
  const query = fold(state.query.trim());
  const openNow = settings.open === true && day === zurichDate();
  return canteens.some((canteen) => campusMatches(canteen.campus) && (!openNow || isOpen(canteen.hours))
    && canteen[meal].some((dish) => fitsSettings(dish)
      && (query === '' || fold(canteen.name).includes(query) || fold(dish.text).includes(query))));
}

function markUnmatchedDays() {
  for (const link of dayLinks) {
    const canteens = dayMenus[dayOf(link)]?.canteens;
    const unmatched = canteens !== undefined && !dayMatches(dayOf(link), canteens, mealOfDay(link, canteens));
    if (link.classList.contains('unmatched') === unmatched) continue;
    link.classList.toggle('unmatched', unmatched);
    // Said to screen readers, which don't see the colour.
    if (unmatched) {
      const note = Object.assign(document.createElement('span'), { className: 'sr-only' });
      setText(note, 'noResults');
      link.append(note);
    } else {
      link.lastElementChild.remove();
    }
  }
}
