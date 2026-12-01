#!/usr/bin/env node
'use strict';
// The record facts strip in a real browser: after a paint every strip fits
// (nothing scrolls, no caption is cut), a quantity that gave up digits
// shows the '…' marker after a true prefix of its exact value and keeps the
// exact value in data-full, and a repeated fit changes nothing. The fit runs
// in phases over all strips: each strip is checked once, then once after
// each of its own cuts — the page lays out once per round, not once per
// step of every strip. Network blocked; data invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-facts-fit');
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

const trades = [];
for (let i = 0; i < 30; i++) {
  const day = new Date(Date.UTC(2024, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  trades.push({ id: 'a' + i, type: 'buy', accountId: 'aave', symbol: 'AAVE', qty: '1.452358452154525712', total: 140 + i, currency: 'EUR', date: day,
    note: 'a fairly long note that takes room ' + i, fxLock: { pair: 'EUR/EUR', rate: 1, source: '1:1', interpolated: false } });
}
const state = JSON.stringify({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', dateFormat: 'YYYY-MM-DD' },
  accounts: [{ id: 'aave', name: 'AAVE', ticker: 'AAVE', kind: 'crypto', createdAt: '2024-01-01T00:00:00.000Z' }],
  trades,
  priceOverrides: { AAVE: { price: 100, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-facts-fit');
  const errors = [];
  for (const width of [1280, 900, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    await page.addInitScript((s) => {
      localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
      localStorage.setItem('inoculens.v2', s);
    }, state);
    await page.goto(base + '/account/aave', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('app-loader').getAttribute('data-app-ready') === '1');
    await page.waitForFunction(() => document.querySelectorAll('.trade-facts').length >= 10);
    const r = await page.evaluate(() => {
      const strips = Array.from(document.querySelectorAll('.trade-facts'));
      const out = { strips: strips.length, unfit: 0, badCut: [], cutCount: 0 };
      strips.forEach(s => {
        if (!factsStripFits(factsStripMeasure(s))) out.unfit++;
        s.querySelectorAll('.stat-row[data-label="Amount"] .stat-val').forEach(v => {
          const full = v.getAttribute('data-full');
          const shown = v.textContent;
          if (full !== '1.452358452154525712 AAVE') out.badCut.push('data-full=' + full);
          if (v.getAttribute('data-fit-cut') === '1') {
            out.cutCount++;
            const m = /^([\d.]+)… AAVE$/.exec(shown);
            if (!m || full.indexOf(m[1]) !== 0) out.badCut.push(shown);
          } else if (shown !== full) out.badCut.push('uncut but different: ' + shown);
        });
      });
      // A second fit over the same page changes nothing.
      const before = strips.map(s => s.innerHTML).join('\n');
      let fits = 0, cuts = 0;
      const of = window.factsStripFits, oc = window.factsStripCutOne;
      window.factsStripFits = function () { fits++; return of.apply(this, arguments); };
      window.factsStripCutOne = function () { const ok = oc.apply(this, arguments); if (ok) cuts++; return ok; };
      syncTradeFactsFit();
      window.factsStripFits = of; window.factsStripCutOne = oc;
      out.idempotent = before === strips.map(s => s.innerHTML).join('\n');
      out.fits = fits; out.cuts = cuts;
      return out;
    });
    console.log('browser-facts-fit: ' + width + 'px strips=' + r.strips + ' cutValues=' + r.cutCount + ' refitCuts=' + r.cuts + ' checks=' + r.fits);
    assert.ok(r.strips >= 10, width + ': strips painted');
    assert.equal(r.unfit, 0, width + ': every strip fits after the paint');
    assert.deepEqual(r.badCut, [], width + ': cut values keep a true prefix and the exact data-full');
    assert.ok(r.idempotent, width + ': a repeated fit changes nothing');
    assert.equal(r.fits, r.strips + r.cuts, width + ': one check per strip plus one per cut (lockstep rounds)');
    if (width === 1280) assert.ok(r.cutCount > 0 && r.cuts > 0, 'the wide desktop case really exercises the digit ladder');
    await page.close();
  }
  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-facts-fit: OK');
})().catch(e => { console.error(e); server.close(); process.exit(1); });
