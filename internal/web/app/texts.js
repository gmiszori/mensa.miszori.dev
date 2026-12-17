// ---------- texts in both languages ----------
//
// Every text on the page is there in English and German, each in a <span lang>; app.css
// shows the spans of the page's language. Texts this script writes follow the same rule, so
// switching the language only has to change <html lang> and a few attributes. The same goes
// for modes: a text a mode changes is there in every mode, each in a <span data-mode-text>,
// and app.css shows those of <html data-mode>.

// textIn is a text in a language and mode: the mode's own, where it has one.
const textIn = (lang, key, m = mode()) => allTexts.modes?.[m]?.[lang]?.[key] ?? allTexts[lang]?.[key] ?? '';
const modesOf = (key) => MODES.filter((m) => ['en', 'de'].some((lang) => allTexts.modes?.[m]?.[lang]?.[key] !== undefined));

function setText(el, key, count) {
  const spans = (m) => ['en', 'de'].map((lang) => Object.assign(document.createElement('span'), {
    lang, textContent: textIn(lang, key, m).replace('%d', count),
  }));
  const changed = modesOf(key);
  if (changed.length === 0) {
    el.replaceChildren(...spans(''));
    return;
  }
  el.replaceChildren(...['', ...changed].map((m) => {
    const variant = document.createElement('span');
    variant.dataset.modeText = m;
    variant.append(...spans(m));
    return variant;
  }));
}

// shownText is the text of el as it shows in a language and the page's mode.
const shownText = (el, lang) => (el.querySelector(`[data-mode-text="${mode()}"] [lang="${lang}"]`)
  || el.querySelector(`[lang="${lang}"]`) || el).textContent.trim();

// Attributes can't hold two languages; they are set to the current one.
// data-i18n="aria-label:settings" sets aria-label to the text "settings".
function showLanguage() {
  root.lang = language();
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const [attr, key] = el.dataset.i18n.split(':');
    el.setAttribute(attr, textIn(language(), key) + (el.dataset.i18nSuffix || ''));
  }
}

// Starred dishes are kept by name. Case and spacing do not matter, and a dish matches by its
// English or its German name.
const starKey = (name) => name.toLowerCase().split(/\s+/).filter(Boolean).join(' ');
const dishKeys = (dish) => [dish.dataset.name, dish.dataset.nameDe].filter(Boolean).map(starKey);
const isStarred = (dish) => dishKeys(dish).some((k) => settings.star.some((n) => starKey(n) === k));
