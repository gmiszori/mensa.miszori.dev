document.addEventListener('DOMContentLoaded', () => {
  for (const selector of LIVE) written.set(selector, document.querySelector(selector).innerHTML);
  const loaded = performance.getEntriesByType('navigation')[0]?.responseStart;
  setClock(document, loaded ? performance.timeOrigin + loaded : Date.now());
  runClock();
  markSections();
  showRefreshes();
  const watch = manage();
  const timelines = [...document.querySelectorAll('[data-timeline]')].map((el) => new Timeline(el));
  pickFeature(timelines.find((t) => t.root.dataset.source === 'features'));
  const average = new WeekdayChart(document.getElementById('weekday-average'), WEEKDAY_CHARTS.average);
  const week = new WeekdayChart(document.getElementById('this-week'), WEEKDAY_CHARTS.week);
  const note = document.querySelector('.live-note');
  acknowledge(note);

  async function loadCharts() {
    const response = await fetch('/admin/data.json', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(response.status);
    const data = await response.json();
    for (const t of timelines) {
      t.raw = data[t.root.dataset.source || t.root.dataset.timeline];
      t.setData(t.pick ? t.pick(t.raw) : t.raw);
    }
    // One scale for both, with room for the number above the highest bar.
    const top = niceMax([...data.weekdays.map((d) => d.average), ...data.week.map((d) => d.reports)].map((v) => v * 1.1), 5);
    average.setData(data.weekdays, top);
    week.setData(data.week, top);
  }

  // load updates everything. Where that fails, e.g. as the Cloudflare Access login ran out, the
  // page says so at its top and beside the charts.
  let started = 0; // when the latest load began
  let updated = Date.now() + ahead; // the server's time at the latest that went well
  async function load(page = true) {
    started = Date.now();
    const [charts, parts] = await Promise.allSettled([loadCharts(), page && update()]);
    const failed = charts.status === 'rejected' || parts.status === 'rejected';
    if (!failed) updated = Date.now() + ahead;
    const since = `Not updated since ${timeText(local(updated / 1000))}`;
    note.innerHTML = failed ? `${since}: <a href="/admin">load the page again</a>` : '';
    if (charts.status === 'rejected') for (const t of timelines) t.info.textContent = `${since}: load the page again`;
    if (page && parts.status === 'fulfilled') watch(); // a refresh may have started by itself
  }
  load(false); // the page itself is new
  setInterval(load, REFRESH);
  // A phone stops timers while the page is out of sight: catch up once it is back.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - started >= REFRESH) load();
  });
});
