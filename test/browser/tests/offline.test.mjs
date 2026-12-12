// Being offline as a state of its own (the connection in sw.js and app.js): noticed also when
// the device doesn't say so (iPhones in flight mode keep requests waiting instead), shown for
// as long as it lasts, and nothing waits for the network meanwhile. The test site's hang mode
// plays flight mode.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connection, forgetPhotos, inEachBrowser, noticeShown, openSite, switchTo, waitFor } from './helpers.mjs';

inEachBrowser((t) => {
  test('offline is noticed with the app open, the notice stays across switches, and goes once back', async () => {
    const s = await openSite(t);
    try {
      await t.site.mode('hang=1');
      // The server answered within the last 10 s: switching now asks it again (see checkedPage).
      await new Promise((resolve) => setTimeout(resolve, 10500));
      await switchTo(s.page, s.days[1]);
      await s.page.waitForFunction(() => !document.getElementById('offline').hidden, null, { timeout: 5000 });
      await waitFor(s.page, async () => (await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data);
        navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
      })) === 'offline', null, { timeout: 6000, polling: 250 });

      // Switching on: the notice never goes, and the days come at once.
      await s.page.evaluate(() => {
        window.noticeHidden = false;
        new MutationObserver(() => { if (document.getElementById('offline').hidden) window.noticeHidden = true; })
          .observe(document.getElementById('offline'), { attributes: true, attributeFilter: ['hidden'] });
      });
      for (const day of [s.days[2], s.days[0]]) {
        const switched = await switchTo(s.page, day);
        assert.equal(switched.skeletons, false, `placeholders switching to ${day}`);
        assert.ok(switched.ms < 1000, `switching to ${day} took ${Math.round(switched.ms)} ms`);
      }
      assert.equal(await s.page.evaluate(() => window.noticeHidden), false, 'the notice went while offline');
      assert.equal(await noticeShown(s.page), true);

      // Back online: noticed within the next check (every 10 s), the notice goes, every day is back.
      await t.site.mode();
      await s.page.waitForFunction(() => document.getElementById('offline').hidden
        && document.querySelectorAll('.cal a.unsaved').length === 0, null, { timeout: 15000 });
      assert.equal(await connection(s.page), 'online');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('offline, a day whose photos weren\'t saved shows at once, without them', async () => {
    const s = await openSite(t);
    try {
      await forgetPhotos(s.page, s.days[1]);
      await t.site.mode('hang=1');
      const page = await s.reopen(); // the app reopened in flight mode
      await page.goto(`${t.site.url}/`);
      await waitFor(page, async () => (await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data);
        navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
      })) === 'offline', null, { timeout: 6000, polling: 250 });
      const switched = await switchTo(page, s.days[1]);
      assert.equal(switched.skeletons, false, 'the placeholders showed');
      assert.ok(switched.ms < 1000, `took ${Math.round(switched.ms)} ms`);
      assert.equal(await noticeShown(page), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('reopening the app offline, the menus don\'t wait long for photos that weren\'t saved', async () => {
    const s = await openSite(t);
    try {
      await forgetPhotos(s.page, s.days[0]);
      await t.site.mode('hang=1');
      const page = await s.reopen(); // the connection isn't known yet
      const start = Date.now();
      const opened = page.goto(`${t.site.url}/?day=${s.days[0]}`, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.body?.dataset.saved && !document.documentElement.classList.contains('loading'), null, { timeout: 10000, polling: 50 });
      const ms = Date.now() - start;
      await opened;
      assert.ok(ms < 2500, `the menus took ${ms} ms`);
      await page.waitForFunction(() => !document.getElementById('offline').hidden, null, { timeout: 2000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });
});
