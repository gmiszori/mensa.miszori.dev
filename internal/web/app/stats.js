// ---------- anonymous usage report ----------
//
// Once a day (Zurich time) per browser, the page tells the server which features are on, so
// the operator sees what is used. Only whether each is on, never its contents: whether
// allergens are hidden, not which (that would be health data); how many canteens and dishes
// are starred, in ranges, not which. No identifier is sent, and the server only adds the report to the day's totals
// (see internal/stats). It is sent only when the server asks for reports (data-stats), and
// never when the visitor turned the setting off, or the browser asks sites not to track
// (Global Privacy Control, Do Not Track). The day of the last report is kept in its own
// localStorage key, apart from the settings; without storage, no report is sent, so a
// browser that can't remember it never counts twice.

function sendStats() {
  if (body.dataset.stats !== 'on' || settings.stats === false || offlineNow()) return;
  if (navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return;
  if (typeof navigator.sendBeacon !== 'function') return;
  const today = zurichDate();
  try {
    if (localStorage.getItem(STATS_KEY) === today) return;
    localStorage.setItem(STATS_KEY, today);
  } catch {
    return;
  }
  const yesNo = (on) => (on ? 'yes' : 'no');
  // A count in ranges (Fields in internal/stats), never the exact number above 2.
  const amount = (n) => (n <= 2 ? String(n) : n <= 5 ? '3-5' : n <= 10 ? '6-10' : '11+');
  const report = {
    v: 1,
    app: yesNo(runsAsApp),
    lang: language(),
    theme: ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system',
    price: priceGroup(),
    diet: ['vegetarian', 'vegan'].includes(settings.diet) ? settings.diet : 'all',
    allergens: yesNo(settings.hide.length > 0),
    campuses: yesNo(settings.campuses.length > 0),
    favourites: amount(settings.fav.length),
    stars: amount(settings.star.length),
    near: yesNo(settings.near === true),
    open: yesNo(settings.open === true),
    budget: yesNo(hasBudget()),
    search: yesNo(settings.search === true),
    openAll: yesNo(settings.openAll === true),
    noFooter: yesNo(settings.noFooter === true),
    informatiker: yesNo(mode() === 'informatiker'),
  };
  const sent = navigator.sendBeacon('/api/stats', new Blob([JSON.stringify(report)], { type: 'application/json' }));
  if (!sent) {
    try { localStorage.removeItem(STATS_KEY); } catch { /* tried again tomorrow */ }
  }
}
