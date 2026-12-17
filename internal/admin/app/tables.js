// markSections marks the sidebar's link to the section being read: the last one whose start has
// passed the top of the screen, or the one just clicked while it is in sight (the last sections
// can't scroll up to the top: the page ends). On narrow screens, where the links are a row, it
// scrolls the row to keep that link in sight.
function markSections() {
  const links = [...document.querySelectorAll('.side a')];
  const targets = links.map((a) => document.getElementById(a.hash.slice(1)));
  let current = -1;
  let clicked = null;
  links.forEach((a, i) => a.addEventListener('click', () => { clicked = i; requestAnimationFrame(mark); }));
  function mark() {
    let now = 0;
    // A link stops at its target's scroll margin, below what is pinned: passed a little before.
    targets.forEach((t, i) => { if (t && t.getBoundingClientRect().top < parseFloat(getComputedStyle(t).scrollMarginTop) + 40) now = i; });
    if (clicked != null) {
      const top = targets[clicked].getBoundingClientRect().top;
      if (top > -20 && top < innerHeight) now = clicked;
      else clicked = null;
    }
    if (now === current) return;
    links[current]?.removeAttribute('aria-current');
    current = now;
    links[current].setAttribute('aria-current', 'location');
    const side = links[current].parentElement;
    if (side.scrollWidth > side.clientWidth) {
      side.scrollTo({ left: links[current].offsetLeft - side.clientWidth / 3, behavior: 'smooth' });
    }
  }
  let queued = false;
  addEventListener('scroll', () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; mark(); });
  }, { passive: true });
  mark();
}

// pickFeature makes the rows of the usage table choose what the chart beside it shows: a
// row's field, with each day's reports split by its values. The first field is shown until
// another is chosen.
function pickFeature(timeline) {
  const table = document.getElementById('live-shares'); // its rows are replaced by swap
  const rows = () => [...table.querySelectorAll('tr[data-key]')];
  const title = timeline.root.querySelector('.chart-title');
  let field;
  timeline.pick = (f) => {
    const parts = (f.values[field] || []).map((value) => ({ value, counts: f.counts[`${field}=${value}`] || [] }));
    // A day's total is its reports with any of the values: null where nothing was recorded.
    const total = f.reports.map((_, i) => (parts.some((p) => p.counts[i] != null) ? parts.reduce((n, p) => n + (p.counts[i] ?? 0), 0) : null));
    return { start: f.start, total, parts };
  };
  const mark = () => {
    for (const r of rows()) r.toggleAttribute('aria-current', r.dataset.field === field);
  };
  const choose = (row, shown = true) => {
    field = row.dataset.field;
    mark();
    title.textContent = row.dataset.label;
    timeline.charts[0].name = row.dataset.label;
    if (timeline.raw) timeline.setData(timeline.pick(timeline.raw));
    // On narrow screens the chart is above the table: bring it into view.
    const r = timeline.root.getBoundingClientRect();
    if (shown && (r.top < 0 || r.bottom > window.innerHeight)) timeline.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  table.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-key]');
    if (row) choose(row);
  });
  table.addEventListener('keydown', (e) => {
    const row = e.target.closest('tr[data-key]');
    if (!row || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    choose(row);
  });
  table.addEventListener('swapped', mark);
  choose(rows()[0], false);
}

// showRefreshes makes the table of refreshes work: a click on a refresh opens the strip of its
// menu pages (and closes the one open before), pointing at a cell of the strip names the page
// and its result, and the arrows below the table show newer or older refreshes.
function showRefreshes() {
  const root = document.getElementById('refreshes');
  let opened = null; // the id of the refresh that is open

  const point = (strip, cell) => {
    for (const c of strip.children) c.classList.toggle('on', c === cell);
    const readout = strip.nextElementSibling;
    if (!cell) {
      readout.textContent = 'Point at a cell to see which menu page it is.';
      return;
    }
    const name = document.createElement('strong');
    name.textContent = cell.dataset.name;
    const result = document.createElement('span');
    if (cell.dataset.status) result.className = `status ${cell.dataset.status}`;
    result.textContent = cell.dataset.text;
    readout.replaceChildren(name, result);
  };
  const open = (row, on) => {
    row.classList.toggle('open', on);
    row.querySelector('button').setAttribute('aria-expanded', on);
    row.nextElementSibling.hidden = !on;
    opened = on ? row.dataset.id : null;
    if (on) point(row.nextElementSibling.querySelector('.strip'), null);
  };

  let loading = false;
  async function turn(link) {
    if (loading) return;
    loading = true;
    try {
      const response = await fetch(link.href, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(response.status);
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (!page.getElementById('refreshes')) throw new Error('not the admin page');
      opened = null;
      swap('#refreshes', page);
      // The arrow just used is a new one now, or gone on the last page.
      (root.querySelector(`.pager [data-to="${link.dataset.to}"]`) || root.querySelector('.pager a'))?.focus({ preventScroll: true });
    } catch {
      location.href = link.href; // e.g. the Cloudflare Access login ran out: this asks for it
    } finally {
      loading = false;
    }
  }

  // The page updating itself keeps the open refresh open.
  root.addEventListener('swapped', () => {
    const row = [...root.querySelectorAll('tr.run')].find((r) => r.dataset.id === opened);
    if (row) open(row, true);
  });
  root.addEventListener('click', (e) => {
    const link = e.target.closest('.pager a');
    if (link) {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return; // a new tab or window
      e.preventDefault();
      turn(link);
      return;
    }
    const cell = e.target.closest('.cell');
    if (cell) point(cell.parentElement, cell); // a tap
    const row = e.target.closest('tr.run');
    if (!row) return;
    const on = !row.classList.contains('open');
    for (const other of root.querySelectorAll('tr.run.open')) open(other, false);
    if (on) open(row, true);
  });
  root.addEventListener('pointerover', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) point(cell.parentElement, cell);
  });
  root.addEventListener('pointerout', (e) => {
    // A finger lifted keeps what it tapped.
    const strip = e.target.closest('.strip');
    if (strip && e.pointerType === 'mouse' && !strip.contains(e.relatedTarget)) point(strip, null);
  });
  root.addEventListener('focusin', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) point(cell.parentElement, cell);
  });
  root.addEventListener('keydown', (e) => {
    const cell = e.target.closest('.cell');
    const next = cell && { ArrowRight: cell.nextElementSibling, ArrowLeft: cell.previousElementSibling }[e.key];
    if (!next) return;
    e.preventDefault();
    cell.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
}
