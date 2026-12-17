// manage makes the buttons under Manage work: a click starts the fetch on the server, and once
// nothing is running any more, the parts of the page that show its results are replaced. It
// returns a function that looks whether a refresh is running, however it started.
function manage() {
  const root = document.getElementById('manage');
  const status = root.querySelector('.manage-status');
  let asked = null; // the button clicked last: { what, target, name }
  let watching = false;

  const setBusy = (state) => {
    for (const b of root.querySelectorAll('button[data-do]')) b.disabled = state[b.dataset.do] || 'off' in b.dataset;
  };
  // outcome says how what was asked for went, from the page's new contents.
  const outcome = (asked) => {
    if (!asked) return '';
    const left = root.querySelectorAll(asked.what === 'photos' ? 'tr[data-photo]' : 'tr[data-failed]');
    const row = [...root.querySelectorAll('tr[data-row]')].find((r) => asked.what === 'refresh' && r.dataset.row === asked.target);
    if (row) return `${asked.name}: ${row.querySelector('.result').textContent}`;
    return left.length ? `Done: ${left.length} still failing` : 'Done: nothing is failing';
  };
  // watch waits until nothing is running, then shows the results.
  async function watch() {
    if (watching) return;
    watching = true;
    managing = true;
    try {
      let waited = false;
      for (;;) {
        const response = await fetch('/admin/manage.json', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(response.status);
        const state = await response.json();
        setBusy(state);
        if (!state.refresh && !state.photos) break;
        waited = true;
        status.textContent = asked ? `Fetching ${asked.name}…` : 'A refresh is running…';
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      const done = asked;
      if (!waited && !done) return;
      await update(true);
      status.textContent = outcome(done);
      if (done && document.activeElement === document.body) {
        [...root.querySelectorAll('button[data-do]')].find((b) => b.dataset.do === done.what && b.dataset.target === done.target)?.focus({ preventScroll: true });
      }
      if (asked === done) asked = null;
    } catch {
      status.textContent = 'The server did not answer: reload the page';
      asked = null;
    } finally {
      watching = false;
      managing = false;
    }
    if (asked) watch(); // clicked while the results came in
  }

  root.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-do]');
    if (!button || button.disabled) return;
    const { do: what, target } = button.dataset;
    const row = button.closest('tr');
    const name = row ? row.cells[0].textContent : target === 'all' && what === 'refresh' ? 'everything' : 'all failed';
    const text = button.textContent;
    managing = true;
    setBusy({ [what]: true });
    button.textContent = 'Fetching…';
    try {
      const response = await fetch(`/admin/${what}`, { method: 'POST', body: new URLSearchParams({ target }), credentials: 'same-origin' });
      // 409: something else is running already, or what was failing isn't any more. 429: too
      // many fetches in a short time.
      if (!response.ok && response.status !== 409 && response.status !== 429) throw new Error(response.status);
      asked = response.ok ? { what, target, name } : null;
      if (!response.ok) button.textContent = text;
      status.textContent = response.ok ? `Fetching ${name}…` : `Not started: ${(await response.text()).trim()}`;
    } catch {
      button.textContent = text;
      status.textContent = 'The server did not answer: reload the page';
      setBusy({});
      managing = watching;
      return;
    }
    watch();
  });
  watch(); // a refresh may be running already
  return watch;
}

// acknowledge makes the button under Status work: the warnings and errors up to when the page was
// made count as seen, so Health turns green unless something fails right now. note is the line at
// the top that says when something went wrong.
function acknowledge(note) {
  document.getElementById('live-status').addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-do="ack"]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const target = button.closest('[data-until]').dataset.until;
      const response = await fetch('/admin/ack', { method: 'POST', body: new URLSearchParams({ target }), credentials: 'same-origin' });
      if (!response.ok) throw new Error(response.status);
      await update();
      note.textContent = '';
    } catch {
      button.disabled = false;
      note.textContent = 'Not acknowledged, as the server did not answer: reload the page';
    }
  });
}
