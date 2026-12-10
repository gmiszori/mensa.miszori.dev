// Switching days in place, through the offline worker (app.js switchDay, sw.js checkedPage).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dishNames, openSite, PHONE, restartWorker, setup, switchTo } from './helpers.mjs';

const t = setup();

test('a saved day shows at once, without placeholders and without downloading it again', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await page.evaluate(() => { window.samePage = true; });
    const switched = await switchTo(page, days[1]);
    assert.equal(switched.skeletons, false, 'the placeholders showed');
    assert.ok(switched.ms < 1500, `took ${Math.round(switched.ms)} ms`);
    assert.equal(new URL(page.url()).searchParams.get('day'), days[1]);
    assert.ok((await dishNames(page)).every((name) => name.endsWith('day 2')), 'not the second day\'s dishes');
    assert.equal(await page.evaluate(() => window.samePage), true, 'the page was loaded again');
    assert.equal(await page.evaluate(() => document.body.dataset.saved), undefined, 'shown as unchecked');
    // The hashes from opening the site (under a minute ago) do: nothing is asked.
    assert.deepEqual(await t.site.log(), []);

    // Hashes from more than a minute ago (here: a restarted worker) are asked for again, the
    // page isn't downloaded.
    await restartWorker(page);
    assert.equal((await switchTo(page, days[2])).skeletons, false, 'the placeholders showed');
    assert.deepEqual(await t.site.log(), ['/api/days']);
    assert.deepEqual(page.errors, []);
  } finally {
    await close();
  }
});

test('a saved day whose menus changed is downloaded again, once', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await t.site.change(days[3]);
    await restartWorker(page); // forget the hashes from before the change
    await switchTo(page, days[3]);
    assert.ok((await dishNames(page)).some((name) => name.endsWith('(changed)')), 'the old menus are shown');
    const log = await t.site.log();
    assert.equal(log.filter((r) => r === '/api/days').length, 1, `asked: ${log}`);
    assert.equal(log.filter((r) => r.startsWith(`/?day=${days[3]}&h=`)).length, 1, `asked: ${log}`);

    // The new copy was saved: back and forth, nothing is downloaded.
    await switchTo(page, days[0]);
    await switchTo(page, days[3]);
    assert.ok((await dishNames(page)).some((name) => name.endsWith('(changed)')));
    assert.deepEqual(await t.site.log(), []);
    assert.deepEqual(page.errors, []);
  } finally {
    await close();
  }
});

test('offline, a saved day comes from the saved copy at once, with the offline notice', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await t.site.mode('down=1');
    await page.setOfflineMode(true);
    const switched = await switchTo(page, days[1]);
    assert.ok(switched.ms < 1500, `took ${Math.round(switched.ms)} ms`);
    assert.ok((await dishNames(page)).every((name) => name.endsWith('day 2')));
    assert.equal(await page.$eval('#offline', (notice) => notice.hidden), false, 'no offline notice');
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await close();
  }
});

test('on a slow connection, the saved copy comes after a short wait and is checked after', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await restartWorker(page);
    await t.site.mode('delay=2500');
    const switched = await switchTo(page, days[1]);
    assert.ok(switched.ms < 2000, `waited for the server: ${Math.round(switched.ms)} ms`);
    assert.ok(await page.evaluate(() => document.body.dataset.saved), 'not marked to be checked');
    // Once the server answers, the check finds the copy current: no notice, every day offered.
    await t.site.mode();
    await page.waitForFunction(() => document.getElementById('offline').hidden
      && document.querySelectorAll('.cal a.unsaved').length === 0, { timeout: 10000 });
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await close();
  }
});

test('opening the site shows the saved copy, then the new menus in place when they changed', async () => {
  const { page, days, close } = await openSite(t);
  try {
    await t.site.change(days[0]);
    await page.goto(`${t.site.url}/?day=${days[0]}`); // the saved copy, checked after
    await page.evaluate(() => { window.samePage = true; });
    await page.waitForFunction(() => [...document.querySelectorAll('.name-text')].some((n) => n.textContent.endsWith('(changed)')), { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.samePage), true, 'the page was loaded again');
    assert.equal(await page.evaluate(() => document.body.dataset.saved), undefined, 'still marked to be checked');
    assert.deepEqual(page.errors, []);
  } finally {
    await close();
  }
});

// iPhones in flight mode don't fail requests, they keep them waiting. Going offline while the
// offline worker still saves the large photos must not keep the saved pages from working. On
// iPhones, the photo being saved then also holds up reading the photos' cache; Chrome doesn't
// do that, so here the worker is made to wait for that cache forever.
test('going offline while photos are still being saved, the saved site still works', async () => {
  const context = await t.browser.createBrowserContext();
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(error.message));
  try {
    await t.site.mode('photodelay=1000'); // the large photos take a while
    await page.setViewport(PHONE);
    await page.goto(`${t.site.url}/`);
    const days = await page.$$eval('.cal a[data-day-link]', (links) => links.length);
    // The pages and their scripts are saved, a large photo is on its way.
    await page.waitForFunction(async (days) => {
      const names = await caches.keys();
      const count = async (name) => (names.includes(name) ? (await (await caches.open(name)).keys()).length : 0);
      return await count('mp-pages') === days && names.some((name) => name.startsWith('mp-static-'))
        && (await (await caches.open('mp-photos')).keys()).some((r) => r.url.includes('-large'));
    }, { timeout: 20000, polling: 200 }, days);

    await t.site.mode('hang=1');
    const worker = await (await page.browserContext().waitForTarget((target) => target.type() === 'service_worker')).worker();
    await worker.evaluate(() => {
      const never = new Promise(() => {});
      const open = caches.open.bind(caches);
      caches.open = (name) => (name === 'mp-photos' ? never : open(name));
      caches.match = () => never; // it would read every cache, the photos' too
    });
    await page.goto(`${t.site.url}/`, { waitUntil: 'domcontentloaded', timeout: 10000 });
    // The script runs: it shows the offline notice, and the day picker opens.
    await page.waitForFunction(() => !document.getElementById('offline').hidden, { timeout: 5000 });
    await page.click('#when');
    await page.waitForSelector('#when.morphed', { timeout: 5000 });
    assert.deepEqual(page.errors, []);
  } finally {
    await t.site.mode();
    await context.close();
  }
});
