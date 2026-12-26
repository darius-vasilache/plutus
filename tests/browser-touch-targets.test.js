#!/usr/bin/env node
'use strict';
// Phones: every control answers a thumb. Measured the way a finger meets the
// page: from the middle of each visible control outwards, for as long as the
// page still hits that control, so an invisible tap area counts and one that a
// neighbour covers does not. All screens and settings tabs, at 390px and
// 320px. Network blocked; all figures are invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-touch-targets');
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

const at = '2025-01-01T00:00:00.000Z';
const lock = { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false };
const rec = (o) => Object.assign({ total: 0, currency: 'EUR', fee: 0, feeCurrency: 'EUR', note: '', fxLock: lock, createdAt: at }, o);
const acc = (id, name, ticker, kind) => ({ id, name, ticker, kind, createdAt: at });
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [acc('btc', 'BTC main', 'BTC', 'crypto'), acc('cash', 'Bank', 'EUR', 'cash')],
  trades: [
    rec({ id: 'b1', type: 'buy', symbol: 'BTC', qty: 1, total: 20000, date: '2025-04-10', accountId: 'btc', txid: 'a1'.repeat(32) }),
    rec({ id: 's1', type: 'sell', symbol: 'BTC', qty: 0.1, total: 3000, date: '2025-04-12', accountId: 'btc' }),
    rec({ id: 'c1', type: 'income', symbol: 'EUR', qty: 1000, total: 1000, date: '2025-04-15', accountId: 'cash' })
  ],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

function measure() {
  const small = [];
  const scope = document.querySelector('dialog[open]') || document;
  scope.querySelectorAll('button, a[href], summary, select, label.sync-check').forEach(e => {
    const s = getComputedStyle(e);
    if (e.disabled || s.visibility !== 'visible' || (e.checkVisibility && !e.checkVisibility())) return;
    // Links inside a sentence, the skip link, and a value line's own links.
    if (e.matches('p a, .skip-link, .tx-link, .lot-link, #app-ver')) return;
    e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    // A disclosure row holds its own add button: meet it at its left end.
    const x = e.matches('summary') ? r.left + 24 : r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = (a, b) => { const t = document.elementFromPoint(a, b); return !!t && (t === e || e.contains(t)); };
    const reach = (dx, dy) => { let n = 0; while (n < 50 && hit(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; };
    const name = (e.id ? '#' + e.id : e.className || e.tagName) + ' "' + (e.textContent.trim() || e.getAttribute('aria-label') || '').slice(0, 20) + '"';
    if (!hit(x, y)) { small.push('covered: ' + name); return; }
    const w = reach(-1, 0) + reach(1, 0) + 1, h = reach(0, -1) + reach(0, 1) + 1;
    // Nine ranges share one row, and the two chart handles stand side by side.
    const minW = e.matches('.history-periods button, .history-range-thumb') ? 23 : (e.matches('.trade-more, .tx-copy, .tx-dup-mark') ? 16 : 36);
    if (h < 36 || w < minW) small.push(w + 'x' + h + ' ' + name);
  });
  window.scrollTo(0, 0);
  if (document.documentElement.scrollWidth > innerWidth) small.push('the page scrolls sideways');
  return small;
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-touch-targets');
  const errors = [];
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript((s) => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      localStorage.setItem('inoculens.v2', s);
    }, state);
    const check = async (name) => assert.deepEqual(await page.evaluate(measure), [], name + ' at ' + width + 'px');
    const open = async (url) => {
      await page.goto(base + url, { waitUntil: 'load' });
      await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
      await page.waitForSelector('#app-loader', { state: 'hidden' }).catch(() => {});
      // The dock and a notice float over the page and move with it.
      await page.addStyleTag({ content: '#dock, #banner { display: none !important; }' });
    };
    await open('/');
    await page.waitForSelector('.history-periods button');
    await check('home');
    await open('/account/btc');
    await page.waitForSelector('.trade-block');
    await check('account');
    await page.evaluate(() => document.querySelectorAll('.trade-block').forEach(c => setTradeCardOpen(c, true)));
    await check('account, cards open');
    await open('/account/cash');
    await page.waitForSelector('.trade-block');
    await check('cash account');
    await page.evaluate(() => { openPrefillTrade('btc', true, 'buy'); });
    await page.waitForTimeout(350);
    await check('record form');
    await page.evaluate(() => { closeDialog('trade-dialog'); openDialog('settings-dialog'); });
    await page.waitForTimeout(350);
    for (const tab of await page.$$('.set-tabs button')) {
      await tab.click();
      await check('settings, ' + (await tab.textContent()).trim());
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-touch-targets: OK');
})().catch(e => { console.error(e); process.exit(1); });
