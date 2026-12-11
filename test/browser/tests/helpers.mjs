// Shared by the browser tests: starts the test site (../site) and a headless Chrome, and
// knows how to do the things every test does, like switching days.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import puppeteer from 'puppeteer-core';

const repo = new URL('../../../', import.meta.url).pathname;

// The browser: CHROME_PATH, else Chrome where GitHub's Ubuntu runners have it.
const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome';

export const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
export const DESKTOP = { width: 1440, height: 900 };

// setup starts the site and the browser before the file's tests and stops them after. It
// returns an object that has them once started.
export function setup() {
  const t = {};
  before(async () => {
    t.site = await startSite();
    t.browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: true,
      // GitHub's runners don't allow Chrome's own sandbox.
      args: process.env.CI ? ['--no-sandbox'] : [],
    });
  });
  after(async () => {
    await t.browser?.close();
    t.site?.stop();
  });
  return t;
}

// startSite builds and starts the test site on a free port.
async function startSite() {
  const binary = join(mkdtempSync(join(tmpdir(), 'mensaplan-site-')), 'site');
  execFileSync('go', ['build', '-o', binary, './test/browser/site'], { cwd: repo, stdio: 'inherit' });
  const child = spawn(binary, ['-addr', '127.0.0.1:0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await new Promise((resolve, reject) => {
    child.stdout.on('data', (data) => {
      const ready = String(data).match(/ready (\S+)/);
      if (ready) resolve(ready[1]);
    });
    child.on('exit', (code) => reject(new Error(`test site exited with ${code}`)));
  });
  const url = `http://${address}`;
  return {
    url,
    stop: () => child.kill(),
    // The site's test controls (see ../site/main.go).
    change: (day) => fetch(`${url}/__test/change?day=${day}`, { method: 'POST' }).then((r) => r.text()),
    mode: (query = '') => fetch(`${url}/__test/mode?${query}`, { method: 'POST' }),
    log: () => fetch(`${url}/__test/log`).then((r) => r.json()),
  };
}

// openSite opens the site in a new, empty browser profile and waits until the offline worker
// has saved every day the picker offers (and their photos). It returns the page and its days.
export async function openSite(t, viewport = PHONE) {
  const context = await t.browser.createBrowserContext();
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(error.message));
  await page.setViewport(viewport);
  await page.goto(`${t.site.url}/`);
  const days = await page.$$eval('.cal a[data-day-link]', (links) => links.map((a) => new URL(a.href).searchParams.get('day')));
  await waitSaved(page, days.length);
  await t.site.log(); // start the tests' request log from here
  return { page, days, close: () => context.close() };
}

// waitSaved waits until the offline worker has saved n pages and all their photos.
export async function waitSaved(page, n) {
  await page.waitForFunction(async (n) => {
    const pages = await caches.open('mp-pages');
    const keys = await pages.keys();
    if (keys.length < n) return false;
    const wanted = new Set();
    for (const key of keys) {
      const html = await (await pages.match(key)).text();
      for (const path of html.match(/\/photos\/[0-9a-f]+(?:-large\d*)?\.jpg/g) || []) wanted.add(path);
    }
    const photos = await caches.open('mp-photos');
    const have = new Set((await photos.keys()).map((r) => new URL(r.url).pathname));
    return [...wanted].every((path) => have.has(path));
  }, { timeout: 30000, polling: 250 }, n);
}

// restartWorker stops the offline worker; the next request starts it again, without what it
// kept in memory (such as the server's hashes from the last minute).
export async function restartWorker(page) {
  const session = await page.createCDPSession();
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
}

// switchTo picks a day in the picker, as a visitor would, and waits until it is shown and
// faded in. It returns how long that took and whether the placeholder cards showed meanwhile.
export async function switchTo(page, day) {
  await page.click('#when');
  await page.waitForSelector('#when.morphed'); // opened all the way: until then, taps miss
  await page.evaluate(() => {
    window.testSwitch = { start: performance.now(), skeletons: false };
    new MutationObserver(() => {
      if (document.documentElement.matches('.loading.waiting')) window.testSwitch.skeletons = true;
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  });
  await page.click(`.cal a[href="/?day=${day}"]`);
  await page.waitForFunction((day) => document.body.dataset.date === day
    && !document.documentElement.classList.contains('loading')
    && document.getElementById('canteens').getAnimations().length === 0, { timeout: 10000 }, day);
  return page.evaluate(() => ({ ms: performance.now() - window.testSwitch.start, skeletons: window.testSwitch.skeletons }));
}

// dishNames lists the names of the dishes shown.
export const dishNames = (page) => page.$$eval('.dishes:not([hidden]) > .dish:not([hidden]) .name-text', (names) => names.map((n) => n.textContent));

// connection is what the offline worker knows about the connection: 'online', 'offline' or
// 'unknown' (see the connection in sw.js).
export const connection = (page) => page.evaluate(() => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = (e) => resolve(e.data);
  navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
}));

// forgetPhotos deletes the saved small photos of a day, as if saving them hadn't got that far,
// and empties the browser's own cache, which would have them too.
export async function forgetPhotos(page, day) {
  await page.evaluate(async (day) => {
    const html = await (await (await caches.open('mp-pages')).match(new URL(`/?day=${day}`, location.href).href)).text();
    const photos = await caches.open('mp-photos');
    for (const path of new Set(html.match(/\/photos\/[0-9a-f]+\.jpg/g))) await photos.delete(new URL(path, location.href).href);
  }, day);
  const session = await page.createCDPSession();
  await session.send('Network.clearBrowserCache');
  await session.detach();
}
