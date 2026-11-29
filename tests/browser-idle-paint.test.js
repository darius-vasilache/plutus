#!/usr/bin/env node
'use strict';
// Background repaints (live price refreshes, FX / history fills, sync pulls)
// never wipe what the owner is doing: an inline editor keeps its unsaved
// text and focus, a text selection survives, a press in progress is not
// interrupted, and the open account ··· menu stays open. The repaint waits
// and lands once the owner is done; a user action still repaints at once.
// Network blocked; data invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-idle-paint');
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
  accounts: [{ id: 'btc', name: 'BTC main', ticker: 'BTC', kind: 'crypto', description: 'Old text', createdAt: '2025-01-01T00:00:00.000Z' }],
  trades: [],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-idle-paint');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/account/btc', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof paintWhenIdle === 'function' && document.querySelector('.detail-head'));
  // Count full paints; internal render() calls resolve through the global.
  await page.evaluate(() => {
    window.__renders = 0;
    const r = window.render;
    window.render = function () { window.__renders++; return r.apply(this, arguments); };
  });
  const renders = () => page.evaluate(() => window.__renders);
  // A marker on the current header box: a repaint replaces the node.
  const mark = () => page.evaluate(() => { document.querySelector('.detail-head').setAttribute('data-test-mark', '1'); });
  const marked = () => page.evaluate(() => !!document.querySelector('.detail-head[data-test-mark]'));
  const idle = async () => { await page.waitForTimeout(400); };

  // 0. Idle owner: a background paint lands at once.
  await page.mouse.click(5, 5);
  await mark();
  let n = await renders();
  assert.equal(await page.evaluate(() => paintWhenIdle()), true, 'idle: paints at once');
  assert.equal(await renders(), n + 1, 'idle: one full paint');
  assert.equal(await marked(), false, 'idle: the page was repainted');

  // 1. Description editor open with unsaved text: price refreshes and other
  //    background paints wait; the text and focus survive.
  await page.evaluate(() => startInlineDescriptionEdit('btc'));
  await page.waitForSelector('[data-description-input]');
  await page.fill('[data-description-input]', '');
  await page.keyboard.type('Half-typed note');
  n = await renders();
  await page.evaluate(() => refreshPrices());
  await page.evaluate(() => paintWhenIdle());
  await page.waitForTimeout(1500);
  assert.equal(await renders(), n, 'editing: no repaint while the editor is open');
  const ed = await page.evaluate(() => {
    const el = document.querySelector('[data-description-input]');
    return el ? { value: el.value, focused: document.activeElement === el } : null;
  });
  assert.ok(ed, 'editing: the editor is still open');
  assert.equal(ed.value, 'Half-typed note', 'editing: unsaved text is kept');
  assert.equal(ed.focused, true, 'editing: the editor keeps focus');
  // Saving repaints (user action) and stores the text.
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => !document.querySelector('[data-description-input]'));
  assert.equal(await page.evaluate(() => peekState().accounts[0].description), 'Half-typed note', 'editing: the edit is saved');
  assert.equal(await page.evaluate(() => idlePaintPending), false, 'editing: the save paint covers the waiting one');

  // 2. A text selection survives a background paint; the paint lands once
  //    the selection is cleared.
  await mark();
  await page.evaluate(() => {
    const el = document.querySelector('.detail-head');
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  const selected = await page.evaluate(() => String(window.getSelection()));
  assert.ok(selected.length > 0, 'selection: text is selected');
  n = await renders();
  assert.equal(await page.evaluate(() => paintWhenIdle()), false, 'selection: the paint waits');
  await page.waitForTimeout(1500);
  assert.equal(await renders(), n, 'selection: no repaint while text is selected');
  assert.equal(await page.evaluate(() => String(window.getSelection())), selected, 'selection: the selection is intact');
  assert.equal(await marked(), true, 'selection: the selected nodes were not replaced');
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.waitForFunction(() => !idlePaintPending, null, { timeout: 3000 });
  assert.equal(await renders(), n + 1, 'selection: the waiting paint lands once cleared');
  assert.equal(await marked(), false, 'selection: the page is repainted afterwards');

  // 3. A press in progress (start of a click, drag or text selection) is
  //    not interrupted.
  await mark();
  const box = await page.locator('.detail-head').boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  n = await renders();
  assert.equal(await page.evaluate(() => paintWhenIdle()), false, 'press: the paint waits');
  await page.waitForTimeout(1200);
  assert.equal(await marked(), true, 'press: nothing repainted under the pointer');
  await page.mouse.up();
  await page.waitForFunction(() => !idlePaintPending, null, { timeout: 3000 });
  assert.equal(await renders(), n + 1, 'press: the paint lands after release');

  // 4. The account ··· menu stays open through a background paint.
  await idle();
  await page.evaluate(() => { document.querySelector('details.menu').setAttribute('open', ''); });
  n = await renders();
  assert.equal(await page.evaluate(() => paintWhenIdle()), false, 'menu: the paint waits');
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(() => !!document.querySelector('details.menu[open]')), true, 'menu: still open');
  await page.evaluate(() => document.querySelector('details.menu').removeAttribute('open'));
  await page.waitForFunction(() => !idlePaintPending, null, { timeout: 3000 });
  assert.equal(await renders(), n + 1, 'menu: the paint lands after it closes');

  // 5. Inline rename: same protection.
  await page.evaluate(() => startInlineRename('btc', document.querySelector('.detail-head'), document.querySelector('.detail-head .detail-name')));
  await page.waitForSelector('[data-rename-input]');
  await page.keyboard.type('X');
  n = await renders();
  await page.evaluate(() => paintWhenIdle());
  await page.waitForTimeout(1200);
  assert.equal(await renders(), n, 'rename: no repaint while renaming');
  assert.equal(await page.evaluate(() => document.querySelector('[data-rename-input]').value), 'X', 'rename: the typed name is kept');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-rename-input]'));

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser-idle-paint: OK');
})().catch(e => { console.error(e); process.exit(1); });
