// The parts of the page that show what the server knows; the rest never changes, or is drawn from
// the charts' data. The headings stay: markSections knows them.
const MANAGE = ['#live-fetch', '#live-retry'];
const LIVE = ['.side a[href="#health"]', '#part-health', '#live-status', '#live-logs', '#refreshes', '#live-photos', '#live-days', '#live-now', '#live-shares', '.page-meta', ...MANAGE];
const written = new Map(); // by part: its HTML as the server wrote it, without what was opened or marked since
const answered = new Map(); // by part: the number of the latest update shown in it
let updates = 0;
let managing = false; // a fetch under Manage is on: its buttons say so

// swap replaces a part of the page with the one of a page just fetched, and tells the part with
// a "swapped" event. What was open, scrolled and focused in it stays so.
function swap(selector, page) {
  const part = document.querySelector(selector);
  const next = page.querySelector(selector);
  if (!part || !next) return;
  written.set(selector, next.innerHTML);
  const open = new Map([...part.querySelectorAll('details[open]')].map((d) => [d.dataset.id, d.querySelector('ul')?.scrollTop]));
  const scrolled = [part, ...part.querySelectorAll('.scroll')].map((el) => el.scrollLeft);
  // The same element in the new part: of the same row, with the same data attributes.
  const key = (el) => [el.tagName, el.closest('[data-id]')?.dataset.id, JSON.stringify(el.dataset)].join(' ');
  const focused = part.contains(document.activeElement) ? document.activeElement : null;

  part.replaceChildren(...next.childNodes);

  for (const d of part.querySelectorAll('details')) {
    if (!open.has(d.dataset.id)) continue;
    d.open = true;
    if (open.get(d.dataset.id)) d.querySelector('ul').scrollTop = open.get(d.dataset.id);
  }
  part.dispatchEvent(new Event('swapped'));
  [part, ...part.querySelectorAll('.scroll')].forEach((el, i) => { if (scrolled[i]) el.scrollLeft = scrolled[i]; });
  if (focused) [...part.querySelectorAll(focused.tagName)].find((el) => key(el) === key(focused))?.focus({ preventScroll: true });
}

// update fetches the page again and shows what changed. done is set once a fetch under Manage is
// over: its parts are then replaced in any case, as their buttons still say it is on.
async function update(done = false) {
  const number = ++updates;
  const shownPage = () => document.querySelector('#refreshes .pager')?.dataset.page || '1';
  const refreshes = shownPage();
  const response = await fetch(`/admin?refreshes=${refreshes}`, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(response.status);
  const arrived = Date.now();
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  if (!page.getElementById('live-status')) throw new Error('not the admin page');
  setClock(page, arrived);
  for (const selector of LIVE) {
    if (answered.get(selector) > number) continue; // a later update was faster
    if (selector === '#refreshes' && shownPage() !== refreshes) continue; // turned meanwhile
    const manage = MANAGE.includes(selector);
    if (manage && managing && !done) continue;
    answered.set(selector, number);
    if ((manage && done) || page.querySelector(selector)?.innerHTML !== written.get(selector)) swap(selector, page);
  }
}

// The clock shows the server's time, whatever this device's says: ahead is by how many
// milliseconds the server's is ahead, measured anew with every update.
let ahead = 0;
function setClock(page, arrived) {
  ahead = Number(page.getElementById('clock').dataset.now) - arrived;
}
function runClock() {
  const clock = document.getElementById('clock');
  const tick = () => {
    const now = Date.now() + ahead;
    clock.textContent = clockText.format(now);
    setTimeout(tick, 1000 - (now % 1000));
  };
  tick();
}
