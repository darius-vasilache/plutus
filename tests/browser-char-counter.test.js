#!/usr/bin/env node
'use strict';
// The account label cap in a real browser: once the counter reaches 0 no
// further character is kept, whether it is typed, pasted, or composed by an
// IME (phone keyboards with word suggestions compose every word, and the
// browser's maxlength does not hold them back). Covers the New account
// dialog and the inline Label editor. Network blocked; data invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-char-counter');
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
  trades: [],
  priceOverrides: { BTC: { price: 30000, vs: 'EUR' } }
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(chromium, 'browser-char-counter');
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof attachCharCounter === 'function' && typeof ACCOUNT_LABEL_MAX === 'number');
  const max = await page.evaluate(() => ACCOUNT_LABEL_MAX);
  const cdp = await page.context().newCDPSession(page);

  // Fills `sel` to one short of the cap, then tries every way past it.
  async function check(sel, where) {
    const field = page.locator(sel);
    await field.focus();
    await field.evaluate((el, n) => { el.value = 'a'.repeat(n); el.dispatchEvent(new Event('input', { bubbles: true })); }, max - 1);
    const info = () => field.evaluate(el => {
      const box = el.closest('.char-counted, .meta-editor').querySelector('.char-counter');
      return { len: el.value.length, value: el.value, num: box.querySelector('.char-counter-num').textContent, state: box.getAttribute('data-state') };
    });
    await page.keyboard.type('bcd');
    let r = await info();
    assert.equal(r.len, max, where + ': typing stops at the cap');
    assert.equal(r.value.slice(-1), 'b', where + ': the first character that fits is kept');
    assert.equal(r.num, '0', where + ': counter shows 0 at the cap');
    assert.equal(r.state, 'full', where + ': counter is full at the cap');

    // An IME (phone keyboard suggestions) composes a word, then commits it.
    await cdp.send('Input.imeSetComposition', { text: 'word', selectionStart: 4, selectionEnd: 4 });
    await cdp.send('Input.insertText', { text: 'word' });
    r = await info();
    assert.equal(r.len, max, where + ': a composed word cannot pass the cap (got ' + r.len + ')');
    assert.equal(r.num, '0', where + ': counter still shows 0 after composition');

    // Text set by script (paste handlers, autofill) is held to the cap too.
    await field.evaluate(el => { el.value += 'pasted'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    r = await info();
    assert.equal(r.len, max, where + ': overflow set by script is trimmed');

    // A phone keyboard composing past the cap (Chrome on Android lets the
    // composed word through maxlength): the word is left alone while it is
    // being composed, then cut to the cap as soon as it is committed.
    await field.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
      el.value += 'typing';
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
    });
    r = await info();
    assert.equal(r.len, max + 6, where + ': a word being composed is not rewritten');
    assert.equal(r.num, '0', where + ': counter shows 0 while composing past the cap');
    await field.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { data: 'typing' })));
    r = await info();
    assert.equal(r.len, max, where + ': the committed word is cut to the cap');

    // Inserting in the middle drops only the overflow at the caret and keeps
    // the tail intact.
    await field.evaluate((el, n) => {
      el.value = 'a'.repeat(n - 3) + 'END';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.setSelectionRange(5, 5);
    }, max);
    await cdp.send('Input.imeSetComposition', { text: 'xyz', selectionStart: 3, selectionEnd: 3 });
    await cdp.send('Input.insertText', { text: 'xyz' });
    r = await info();
    assert.equal(r.len, max, where + ': mid-text insertion stays at the cap');
    assert.equal(r.value.slice(-3), 'END', where + ': the text after the caret is kept');

    // An emoji that does not fit is dropped whole, never as half a pair.
    await field.evaluate((el, n) => { el.value = 'a'.repeat(n - 1); el.dispatchEvent(new Event('input', { bubbles: true })); el.setSelectionRange(n - 1, n - 1); }, max);
    await cdp.send('Input.insertText', { text: '\u{1F600}' });
    r = await info();
    assert.ok(r.len <= max, where + ': an emoji cannot pass the cap');
    assert.ok(!/[\uD800-\uDBFF]$/.test(r.value), where + ': no half surrogate pair is left behind');
    assert.equal(r.num, String(max - r.len), where + ': counter matches what is left');
  }

  // New account dialog.
  await page.evaluate(() => { const b = document.querySelector('[data-open-dialog="account-dialog"], #add-account, #new-account'); if (b) b.click(); else openDialog('account-dialog'); });
  await page.waitForSelector('#na-address', { state: 'visible' });
  await check('#na-address', 'new account dialog');
  await page.evaluate(() => closeDialog('account-dialog'));

  // Inline Label editor on the account page.
  await page.evaluate(() => { location.hash = ''; });
  await page.goto(base + '/account/btc', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof startInlineLabelEdit === 'function' && document.querySelector('.detail-head'));
  await page.evaluate(() => startInlineLabelEdit('btc'));
  await page.waitForSelector('[data-label-input]');
  await check('[data-label-input]', 'inline label editor');

  assert.deepEqual(errors, [], 'no page errors');
  await browser.close();
  server.close();
  console.log('browser-char-counter: OK');
})().catch(e => { console.error(e); process.exit(1); });
