// ---------- the budget ----------

const budgetSlider = document.getElementById('budget');
const budgetValue = document.getElementById('budget-value');
const overBelow = document.getElementById('over-below');

// Shows the budget in the sheet: the slider, its value and the tick box.
function showBudget() {
  budgetSlider.value = hasBudget() ? settings.budget : BUDGET_OFF;
  if (hasBudget()) budgetValue.textContent = `CHF ${settings.budget.toFixed(2)}`;
  else setText(budgetValue, 'noLimit');
  budgetSlider.setAttribute('aria-valuetext', hasBudget() ? budgetValue.textContent : textIn(language(), 'noLimit'));
  overBelow.checked = settings.overBelow === true;
  overBelow.disabled = !hasBudget();
}

// The dishes move between the two parts of each list as the budget or price group changes.
function applyBudget() {
  sortAllDishes();
  apply();
}

budgetSlider.addEventListener('input', () => {
  const value = Number(budgetSlider.value);
  if (value >= BUDGET_OFF) delete settings.budget;
  else settings.budget = value;
  showBudget();
  applyBudget();
});
budgetSlider.addEventListener('change', saveSettings);
overBelow.addEventListener('change', () => {
  settings.overBelow = overBelow.checked;
  saveSettings();
  apply();
});

function showTheme() {
  const root = document.documentElement;
  if (settings.theme === 'light' || settings.theme === 'dark') root.dataset.theme = settings.theme;
  else delete root.dataset.theme;
}

const applySetting = {
  price: () => { showPrices(); applyBudget(); },
  theme: showTheme,
  lang: () => { showLanguage(); showBudget(); labelSelects(); fitControls(); },
  near: locate,
  search: showSearch,
  noFooter: () => root.toggleAttribute('data-no-footer', settings.noFooter === true),
  openAll: () => { openAll(settings.openAll === true); lastLayout = ''; placeCards(); },
  // Open dishes get shorter or taller, so the columns are laid out anew.
  hideNutrition: () => {
    root.toggleAttribute('data-hide-nutrition', settings.hideNutrition === true);
    lastLayout = '';
    placeCards();
  },
};

// The search bar shows only when turned on; turning it off also ends a search.
function showSearch() {
  root.toggleAttribute('data-search', settings.search === true);
  if (settings.search !== true && state.query !== '') {
    searchInput.value = '';
    state.query = '';
  }
  apply();
}

// Whether an on/off setting is on. Most are off until turned on; one marked
// data-default="on" (the usage reports) is on until turned off.
const switchOn = (group) => (group.dataset.default === 'on'
  ? settings[group.dataset.setting] !== false
  : settings[group.dataset.setting] === true);

// Shows the saved settings in the sheet's buttons.
function showSettingsSheet() {
  for (const group of dialog.querySelectorAll('[data-setting]')) {
    const key = group.dataset.setting;
    if (key === 'star') continue;
    if (group.matches('.switch')) {
      group.setAttribute('aria-checked', String(switchOn(group)));
      continue;
    }
    let value = key === 'lang' ? language() : settings[key];
    if (key === 'price' && !['staff', 'external'].includes(value)) value = 'student';
    if (key === 'diet' && !['vegetarian', 'vegan'].includes(value)) value = '';
    if (key === 'theme' && !['light', 'dark'].includes(value)) value = 'system';
    for (const b of group.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(Array.isArray(value) ? value.includes(b.value) : b.value === value));
    }
  }
  showStarredList();
  showBudget();
  syncSelects();
}

for (const group of dialog.querySelectorAll('[data-setting]')) {
  const key = group.dataset.setting;
  group.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (group.matches('.switch')) {
      // An on/off setting.
      settings[key] = !switchOn(group);
      group.setAttribute('aria-checked', String(settings[key]));
      saveSettings();
      (applySetting[key] || apply)();
      return;
    }
    if (key === 'star') {
      // Unstarring from the list of starred dishes.
      button.remove();
      setStarred(button.value, false);
      return;
    }
    if (Array.isArray(settings[key])) {
      // Several values: campuses, hidden allergens.
      const on = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(on));
      settings[key] = settings[key].filter((v) => v !== button.value);
      if (on) settings[key].push(button.value);
      showSummaries();
    } else {
      // One value: price, diet, language, theme.
      for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === button));
      settings[key] = button.value;
    }
    saveSettings();
    syncSelects();
    // The new language changes the length of the texts above the language setting; it
    // stays where it is, under the visitor's finger.
    if (key === 'lang') keepInPlace(document.getElementById('lang-setting'), applySetting.lang);
    else (applySetting[key] || apply)();
  });
}

// Runs change() and scrolls the sheet so that el stays where it was on screen.
function keepInPlace(el, change) {
  const before = el.getBoundingClientRect().top;
  change();
  dialog.scrollTop += el.getBoundingClientRect().top - before;
}
