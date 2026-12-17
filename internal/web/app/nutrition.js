// ---------- nutrition ----------
//
// A dish carries its nutrition values as numbers, per 100 g and, where the canteen publishes the
// portion's weight, for the whole portion (see nutrients in page.go). The labels are in the page
// once, as <template>s, and are copied in when first shown.

const NUTRIENTS = ['energy', 'fat', 'saturates', 'carbohydrates', 'sugars', 'fibre', 'protein', 'salt'];
const KJ_PER_KCAL = 4.184;
const published = (v) => v !== undefined && v !== '-';

// What a dish's values are per: the portion, where its weight is known, and 100 g. Each has its
// values in the order of NUTRIENTS.
function valuesPer(dish) {
  const per = { '100g': dish.dataset.nutrition.split(' ') };
  if (dish.dataset.portion) per.portion = dish.dataset.portion.split(' ');
  return per;
}

// keepPer leaves only the parts of el that are per one of the given, and writes the portion's
// weight where it belongs.
function keepPer(el, dish, kept) {
  for (const part of el.querySelectorAll('[data-per]')) if (!kept.includes(part.dataset.per)) part.remove();
  for (const grams of el.querySelectorAll('[data-grams]')) grams.textContent = `${dish.dataset.portionG} g`;
}

// The summary: the four values most people look for, per portion if possible. With the "Hide
// nutrition" setting on it is hidden (html[data-hide-nutrition] in app.css), and only the list
// of all values shows, once its button is tapped.
function addSummary(details) {
  const dish = details.closest('.dish');
  if (!dish.dataset.nutrition || details.querySelector('.macros')) return;
  const summary = document.getElementById('nutrition-summary').content.cloneNode(true);
  const per = valuesPer(dish);
  const values = per.portion || per['100g'];
  keepPer(summary, dish, [per.portion ? 'portion' : '100g']);
  for (const item of summary.querySelectorAll('[data-key]')) {
    const v = values[NUTRIENTS.indexOf(item.dataset.key)];
    item.querySelector('b').textContent = !published(v) ? '–' : item.dataset.key === 'energy' ? v : `${Number(v)} g`;
  }
  details.querySelector('.actions').before(summary);
}

// The list of all values, added after the dish's buttons the first time it's opened: per
// portion and per 100 g in two columns, or only per 100 g.
function addNutrition(details) {
  const actions = details.querySelector('.actions');
  let wrap = actions.nextElementSibling;
  if (wrap?.classList.contains('nutrition-wrap')) return wrap;
  wrap = document.getElementById('nutrition-list').content.firstElementChild.cloneNode(true);
  const dish = details.closest('.dish');
  const per = valuesPer(dish);
  keepPer(wrap, dish, Object.keys(per));
  wrap.querySelector('.nutrition').classList.toggle('two', per.portion !== undefined);
  NUTRIENTS.forEach((key, i) => {
    const row = wrap.querySelector(`[data-key="${key}"]`);
    if (!published(per['100g'][i])) {
      row.remove();
      return;
    }
    for (const cell of row.querySelectorAll('dd')) {
      const v = per[cell.dataset.per][i];
      if (key !== 'energy') cell.textContent = `${Number(v)} g`;
      // With two columns, the kilojoules go below the calories.
      else cell.textContent = `${v} kcal${per.portion ? '\n' : ' · '}${Math.round(v * KJ_PER_KCAL)} kJ`;
    }
  });
  actions.after(wrap);
  return wrap;
}

function toggleNutrition(button) {
  const open = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(open));
  const wrap = addNutrition(button.closest('details'));
  wrap.getAnimations().forEach((a) => a.cancel());
  if (reduceMotion.matches) {
    wrap.hidden = !open;
    return;
  }
  wrap.hidden = false;
  const frames = [{ height: '0px', opacity: 0 }, { height: `${wrap.scrollHeight}px`, opacity: 1 }];
  const animation = wrap.animate(open ? frames : frames.reverse(), { duration: DURATION * 0.75, easing: 'ease-in-out' });
  if (!open) animation.onfinish = () => { wrap.hidden = true; };
}
