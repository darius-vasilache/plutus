#!/usr/bin/env node
'use strict';
// The service worker in a real browser: once installed, the app opens with
// no network at all (app page and its files from the worker's cache, data
// from the browser's own storage), at the address of an account page too.
// The worker caches only this site's files: no request to another origin,
// and no data, is ever stored. (The app registers it on https only; this
// test registers it on the local test server, which browsers allow.)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-offline');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/' || p.indexOf('/account') === 0) p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});

const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [{ id: 'btc', name: 'Offline wallet', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades: [{ id: 'b1', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.1, total: 3000, currency: 'EUR', date: '2025-02-01' }],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-offline');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app-loader').getAttribute('data-app-ready') === '1');
  assert.equal(await page.evaluate(() => registerShellWorker()), false, 'the app itself registers only on https');
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready));
  // Install precached the app page and its files.
  await page.waitForFunction(async () => {
    const c = await caches.open('plutus-shell-v1');
    const keys = (await c.keys()).map(r => new URL(r.url).pathname);
    return keys.includes('/') && keys.includes('/js/app.js') && keys.includes('/css/base.css');
  }, null, { timeout: 20000 });
  const cached = await page.evaluate(async () => (await (await caches.open('plutus-shell-v1')).keys()).map(r => r.url));
  assert.ok(cached.every(u => u.startsWith(base + '/')), 'only this site\'s files are cached');
  assert.ok(!cached.some(u => /inoculens\.v2|localStorage/.test(u)));

  // Offline: reload, and open an account page by its address.
  await ctx.setOffline(true);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted === true, null, { timeout: 20000 });
  assert.ok(await page.evaluate(() => document.body.innerText.includes('Offline wallet')), 'the ledger shows offline');
  await page.goto(base + '/account/btc', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted === true, null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => accountDetailId()), 'btc', 'an account address opens offline too');
  await ctx.setOffline(false);
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-offline: OK');
})().catch(e => { console.error(e); server.close(); process.exit(1); });
