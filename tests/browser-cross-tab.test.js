#!/usr/bin/env node
'use strict';
// Two tabs of the app in one browser: an account saved in one tab shows up
// in the other without a reload (and the other tab asks for its new
// ticker's price), and sync flows take turns across tabs: while one tab
// holds the sync lock, a background run in the other steps aside and a
// manual one waits for it. Network blocked; data invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-cross-tab');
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
  accounts: [{ id: 'btc', name: 'BTC main', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades: [{ id: 'b1', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.1, total: 3000, currency: 'EUR', date: '2025-02-01' }],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-cross-tab');
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  const priceAsks = [];
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => { priceAsks.push(r.request().url()); return r.abort(); });
  await ctx.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
  }, state);
  const a = await ctx.newPage();
  const b = await ctx.newPage();
  for (const p of [a, b]) {
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(base + '/', { waitUntil: 'load' });
    await p.waitForFunction(() => document.getElementById('app-loader').getAttribute('data-app-ready') === '1');
  }

  // A saves a new account; B shows it without a reload.
  const asksBefore = priceAsks.length;
  await a.evaluate(() => {
    const st = loadState();
    st.accounts.push({ id: 'sol', name: 'Added in tab A', ticker: 'SOL', kind: 'crypto', createdAt: new Date().toISOString() });
    saveState(st);
    render();
  });
  await b.waitForFunction(() => document.body.innerText.includes('Added in tab A'), null, { timeout: 15000 });
  await b.waitForTimeout(300);
  assert.ok(priceAsks.slice(asksBefore).some(u => /SOL|solana/i.test(u)), 'tab B asked for the new ticker\'s price');

  // Sync lock: A holds it; B's background run steps aside, B's manual run waits.
  await a.evaluate(() => {
    window.__release = null;
    navigator.locks.request('plutus-sync', () => new Promise(res => { window.__release = res; }));
  });
  await a.waitForFunction(() => typeof window.__release === 'function');
  const bg = await b.evaluate(() => {
    let ran = false;
    return syncWithTabLock(true, () => { ran = true; return 'ran'; }).then(r => ({ r, ran }));
  });
  assert.deepEqual(bg, { r: 'busy-elsewhere', ran: false }, 'a background sync never runs beside another tab\'s');
  await b.evaluate(() => {
    window.__manual = 'waiting';
    syncWithTabLock(false, () => { window.__manual = 'ran'; return 'ran'; });
  });
  await b.waitForTimeout(300);
  assert.equal(await b.evaluate(() => window.__manual), 'waiting', 'a manual sync waits for the other tab');
  await a.evaluate(() => window.__release());
  await b.waitForFunction(() => window.__manual === 'ran', null, { timeout: 5000 });
  // The page-load style check reports busy instead of running beside it.
  await a.evaluate(() => { navigator.locks.request('plutus-sync', () => new Promise(res => { window.__release2 = res; })); });
  await a.waitForFunction(() => typeof window.__release2 === 'function');
  assert.equal(await b.evaluate(() => syncCheckRemoteNow()), 'busy');
  await a.evaluate(() => window.__release2());

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-cross-tab: OK');
})().catch(e => { console.error(e); server.close(); process.exit(1); });
