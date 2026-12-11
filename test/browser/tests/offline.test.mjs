// Being offline as a state of its own (the connection in sw.js and app.js): noticed also when
// the device doesn't say so (iPhones in flight mode keep requests waiting instead), shown for
// as long as it lasts, and nothing waits for the network meanwhile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connection, forgetPhotos, openSite, restartWorker, setup, switchTo } from './helpers.mjs';

const t = setup();
const noticeShown = (page) => page.$eval('#offline', (notice) => !notice.hidden);

test('offline is noticed with the app open, the notice stays across switches, and goes once back', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await t.site.mode('hang=1');
    await restartWorker(page); // forget the server's last answer
    await switchTo(page, days[1]);
    await page.waitForFunction(() => !document.getElementById('offline').hidden, { timeout: 5000 });
    await page.waitForFunction(async () => (await new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (e) => resolve(e.data);
      navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
    })) === 'offline', { timeout: 6000, polling: 250 });

    // Switching on: the notice never goes, and the days come at once.
    await page.evaluate(() => {
      window.noticeHidden = false;
      new MutationObserver(() => { if (document.getElementById('offline').hidden) window.noticeHidden = true; })
        .observe(document.getElementById('offline'), { attributes: true, attributeFilter: ['hidden'] });
    });
    for (const day of [days[2], days[0]]) {
      const switched = await switchTo(page, day);
      assert.equal(switched.skeletons, false, `placeholders switching to ${day}`);
      assert.ok(switched.ms < 1000, `switching to ${day} took ${Math.round(switched.ms)} ms`);
    }
    assert.equal(await page.evaluate(() => window.noticeHidden), false, 'the notice went while offline');
    assert.equal(await noticeShown(page), true);

    // Back online: noticed within the next check (every 10 s), the notice goes, every day is back.
    await t.site.mode();
    await page.waitForFunction(() => document.getElementById('offline').hidden
      && document.querySelectorAll('.cal a.unsaved').length === 0, { timeout: 15000, polling: 250 });
    assert.equal(await connection(page), 'online');
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await close();
  }
});

test('offline, a day whose photos weren\'t saved shows at once, without them', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await forgetPhotos(page, days[1]);
    await t.site.mode('hang=1');
    await restartWorker(page);
    await switchTo(page, days[2]); // finds out it is offline
    await page.waitForFunction(() => !document.getElementById('offline').hidden, { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 3500)); // the server's silence takes 3 s to count
    assert.equal(await connection(page), 'offline');
    const switched = await switchTo(page, days[1]);
    assert.equal(switched.skeletons, false, 'the placeholders showed');
    assert.ok(switched.ms < 1000, `took ${Math.round(switched.ms)} ms`);
    assert.equal(await noticeShown(page), true);
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await close();
  }
});

test('opening the site offline, the menus don\'t wait long for photos that weren\'t saved', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await forgetPhotos(page, days[0]);
    await t.site.mode('hang=1');
    await restartWorker(page); // as after the app was closed: the connection isn't known yet
    const start = Date.now();
    const opened = page.goto(`${t.site.url}/?day=${days[0]}`).catch(() => {}); // timed below
    await page.waitForFunction(() => document.body?.dataset.saved && !document.documentElement.classList.contains('loading'), { timeout: 10000, polling: 50 });
    const ms = Date.now() - start;
    await opened;
    assert.ok(ms < 2500, `the menus took ${ms} ms`);
    await page.waitForFunction(() => !document.getElementById('offline').hidden, { timeout: 5000 });
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await close();
  }
});
