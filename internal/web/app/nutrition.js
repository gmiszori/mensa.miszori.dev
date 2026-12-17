// ---------- nutrition ----------
//
// A dish carries its nutrition values per 100 g as numbers (see nutrients in page.go);
// the labels are in the page once, as <template>s, and are copied in when first shown.

const NUTRIENTS = ['energy', 'fat', 'saturates', 'carbohydrates', 'sugars', 'fibre', 'protein', 'salt'];
const KJ_PER_KCAL = 4.184;
const published = (v) => v !== undefined && v !== '-';

// The portion's weight, after "per 100 g", if the canteen publishes it.
function showPortion(el, dish) {
  if (dish.dataset.portionG) el.querySelector('[data-grams]').textContent = `${dish.dataset.portionG} g`;
  else el.querySelector('[data-portion]').remove();
}

// The summary: the four values most people look for. With the "Hide nutrition" setting on it
// is hidden (html[data-hide-nutrition] in app.css), and only the list of all values shows,
// once its button is tapped.
function addSummary(details) {
  const dish = details.closest('.dish');
  if (!dish.dataset.nutrition || details.querySelector('.macros')) return;
  const summary = document.getElementById('nutrition-summary').content.cloneNode(true);
  const values = dish.dataset.nutrition.split(' ');
  showPortion(summary, dish);
  for (const item of summary.querySelectorAll('[data-key]')) {
    const v = values[NUTRIENTS.indexOf(item.dataset.key)];
    item.querySelector('b').textContent = !published(v) ? '–' : item.dataset.key === 'energy' ? v : `${Number(v)} g`;
  }
  details.querySelector('.actions').before(summary);
}

// The list of all values, added after the dish's buttons the first time it's opened.
function addNutrition(details) {
  const actions = details.querySelector('.actions');
  let wrap = actions.nextElementSibling;
  if (wrap?.classList.contains('nutrition-wrap')) return wrap;
  wrap = document.getElementById('nutrition-list').content.firstElementChild.cloneNode(true);
  const dish = details.closest('.dish');
  showPortion(wrap, dish);
  const values = dish.dataset.nutrition.split(' ');
  NUTRIENTS.forEach((key, i) => {
    const row = wrap.querySelector(`[data-key="${key}"]`);
    const v = values[i];
    if (!published(v)) row.remove();
    else row.querySelector('dd').textContent = key === 'energy' ? `${v} kcal · ${Math.round(v * KJ_PER_KCAL)} kJ` : `${Number(v)} g`;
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
