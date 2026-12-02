#!/usr/bin/env node
'use strict';
// The sign-in popup of a sync drive comes back to the app's address with the
// authorization code in it. It hands the code to the window that opened it
// and closes, without booting the app: no request to any other origin (no
// prices, rates or analytics, even with analytics accepted, on a page whose
// address holds a sign-in code). A normal page load still boots.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-oauth-popup');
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
  accounts: [{ id: 'btc', name: 'Wallet', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades: [{ id: 'b1', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.1, total: 3000, currency: 'USD', date: '2025-02-01' }],
  priceOverrides: {}
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-oauth-popup');
  const ctx = await browser.newContext();
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await ctx.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'accepted' }));
    if (!localStorage.getItem('inoculens.v2')) localStorage.setItem('inoculens.v2', s);
  }, state);
  const outside = new Map(); // page -> outside URLs it requested
  ctx.on('request', req => {
    let pg = null;
    try { pg = req.frame().page(); } catch (e) { pg = null; }
    if (!pg || req.url().startsWith(base)) return;
    if (!outside.has(pg)) outside.set(pg, []);
    outside.get(pg).push(req.url());
  });
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted === true, null, { timeout: 20000 });
  assert.ok((outside.get(page) || []).length > 0, 'a normal load boots (it asks for prices)');

  await page.evaluate(() => {
    window.__msgs = [];
    window.addEventListener('message', e => { if (e.origin === location.origin) window.__msgs.push(e.data); });
  });
  const [popup] = await Promise.all([
    ctx.waitForEvent('page'),
    page.evaluate(() => { window.open('/?state=plutus-dropbox-T3st&code=abc123', 'plutus-oauth', 'width=540,height=680'); })
  ]);
  popup.on('pageerror', e => errors.push('popup: ' + e.message));
  await page.waitForFunction(() => window.__msgs.some(m => m && m.type === 'plutus-oauth'), null, { timeout: 15000 });
  const msg = await page.evaluate(() => window.__msgs.find(m => m && m.type === 'plutus-oauth'));
  assert.deepEqual(msg, { type: 'plutus-oauth', code: 'abc123', error: null, state: 'plutus-dropbox-T3st' }, 'the code reaches the opener');
  if (!popup.isClosed()) await popup.waitForEvent('close', { timeout: 10000 });
  assert.ok(popup.isClosed(), 'the popup closes itself');
  assert.deepEqual(outside.get(popup) || [], [], 'the popup asks no other origin (no boot, no analytics)');
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-oauth-popup: OK');
})().catch(e => { console.error(e); server.close(); process.exit(1); });
