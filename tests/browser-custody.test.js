#!/usr/bin/env node
'use strict';
// Third-party custody through the real form, in a real browser: funds held
// for someone else show in the wallet quantity and the "Held for others"
// card, never in Value, cost or P&L; the handover's optional network fee is
// saved, paid from own funds and booked as a fee; a stale fee value never
// blocks another record type. Network blocked; all figures invented.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadChromium, launchChromium } = require('./browser-env');

const chromium = loadChromium('browser-custody');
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
  const browser = await launchChromium(chromium, 'browser-custody');
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  await page.addInitScript((s) => {
    localStorage.setItem('inoculens.consent.v1', JSON.stringify({ choice: 'declined' }));
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('inoculens.v2', s); sessionStorage.setItem('seeded', '1'); }
  }, state);
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);

  // Fill the form like a user (input + change events) and submit. Returns
  // the form error when nothing was saved.
  async function submit(open, fields) {
    const before = await page.evaluate(() => JSON.stringify(loadState().trades));
    await page.evaluate(({ open, fields }) => {
      if (open.edit) openEditTrade(open.edit); else openPrefillTrade(open.account, true, open.type);
      if (!open.edit) syncTradeTypeUI();
      Object.keys(fields).forEach(id => {
        const e = document.getElementById(id);
        if (!e) throw new Error('no field #' + id);
        e.value = fields[id];
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
      });
      document.getElementById('t-submit').click();
    }, { open, fields });
    const saved = await page.waitForFunction((b) => !tradeSubmitBusy && (JSON.stringify(loadState().trades) !== b || document.getElementById('t-error').textContent.trim() !== ''), before, { timeout: 20000 })
      .then(() => page.evaluate((b) => JSON.stringify(loadState().trades) !== b, before));
    if (saved) return null;
    const err = await page.evaluate(() => document.getElementById('t-error').textContent.trim());
    await page.evaluate(() => { const d = document.getElementById('trade-dialog'); if (d && d.open) d.close(); });
    return err;
  }
  const trades = () => page.evaluate(() => loadState().trades);
  const byType = async (type) => (await trades()).filter(t => t.type === type);

  assert.equal(await submit({ account: 'btc', type: 'buy' }, { 't-qty': '1', 't-total': '20000', 't-date': '2025-01-10' }), null);

  // Receipt: no fiat, no fee; the fee field stays hidden for a receipt.
  await page.evaluate(() => { openPrefillTrade('btc', true, 'custody-in'); syncTradeTypeUI(); });
  assert.equal(await page.$eval('#t-custodyfee-row', el => el.hidden), true, 'no fee on a receipt');
  await page.evaluate(() => document.getElementById('trade-dialog').close());
  assert.equal(await submit({ account: 'btc', type: 'custody-in' }, { 't-qty': '0.5', 't-date': '2025-02-01' }), null);
  const cin = (await byType('custody-in'))[0];
  assert.equal(Number(cin.qty), 0.5);
  assert.equal(cin.networkFee, undefined);

  // The account view: Quantity holds both, Value and P&L only what is owned.
  await page.goto(base + '/account/btc', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
  await page.waitForSelector('.detail-stats .card[data-label="Held for others"]');
  const card = (label) => page.$eval('.detail-stats .card[data-label="' + label + '"] .card-value', el => el.textContent.trim());
  assert.match(await card('Quantity'), /^1\.50* BTC$/);
  assert.match(await card('Held for others'), /^0\.50* BTC$/);
  assert.match(await card('Value'), /30,000\.00/);
  assert.match(await card('Unrealized'), /10,000\.00/);

  // Home: Available holds what the wallets hold (1.5 BTC = 45,000); net
  // worth only what is owned (1 BTC = 30,000), and its note says why.
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof uiBooted !== 'undefined' && uiBooted);
  await page.waitForFunction(() => /30,000/.test(document.getElementById('hero-networth-value').textContent));
  assert.match(await page.textContent('#hero-value-num'), /45,000\.00/);
  assert.match(await page.textContent('#hero-networth-value'), /30,000\.00/);
  assert.match(await page.textContent('#hero-networth-note'), /^excl\. €15,000\.00 held for others$/);

  // More than is held for others cannot be handed over.
  const tooMuch = await submit({ account: 'btc', type: 'custody-out' }, { 't-qty': '0.6', 't-date': '2025-03-01' });
  assert.match(tooMuch || '', /0\.50* BTC held for others/, 'over-handover refused: ' + tooMuch);
  // A fee larger than the owner's own funds is refused too.
  const feeTooBig = await submit({ account: 'btc', type: 'custody-out' }, { 't-qty': '0.5', 't-custodyfee': '2', 't-date': '2025-03-01' });
  assert.match(feeTooBig || '', /paid from your own funds/, 'fee over own funds refused: ' + feeTooBig);

  // Handover with a fee typed in: saved, and it was the bug that blocked it.
  assert.equal(await submit({ account: 'btc', type: 'custody-out' }, { 't-qty': '0.5', 't-custodyfee': '0.0001', 't-date': '2025-03-01' }), null);
  const cout = (await byType('custody-out'))[0];
  assert.equal(Number(cout.qty), 0.5);
  assert.equal(Number(cout.networkFee), 0.0001);

  // Editing restores the type and the fee; clearing the fee removes it.
  await page.evaluate((id) => openEditTrade(id), cout.id);
  assert.equal(await page.inputValue('#t-side'), 'custody-out');
  assert.equal(await page.inputValue('#t-custodyfee'), '0.0001');
  await page.evaluate(() => document.getElementById('trade-dialog').close());
  assert.equal(await submit({ edit: cout.id }, { 't-custodyfee': '' }), null);
  assert.equal((await byType('custody-out'))[0].networkFee, undefined, 'cleared fee is gone');
  assert.equal(await submit({ edit: cout.id }, { 't-custodyfee': '0.0001' }), null);

  // A stale value in the hidden fee field never blocks or leaks into a buy.
  assert.equal(await submit({ account: 'btc', type: 'buy' }, { 't-qty': '0.1', 't-total': '3000', 't-date': '2025-04-01', 't-custodyfee': 'junk' }), null);
  const lastBuy = (await byType('buy')).find(t => t.date === '2025-04-01');
  assert.equal(lastBuy.networkFee, undefined);

  // Accounting: custody leaves owned figures untouched; the fee is the
  // owner's crypto fee (0.0001 BTC at the 20,000 entry = 2 EUR, FIFO).
  const pf = await page.evaluate(() => {
    const p = computePortfolio(loadState().trades, { BTC: 30000 }, 'fifo');
    const r = p.byAccount.btc.get('BTC');
    return { qty: r.qtyHeld, owned: r.ownedQty, custody: r.custodyQty, income: r.income, realized: r.realized, feesQty: p.totals.feesCryptoQty, exact: exactQtyHeldString(loadState().trades, 'btc', 'BTC') };
  });
  const near = (a, b, w) => assert.ok(Math.abs(a - b) < 1e-9, w + ': ' + a + ' vs ' + b);
  near(pf.qty, 1.0999, 'wallet quantity'); near(pf.owned, 1.0999, 'owned'); near(pf.custody, 0, 'nothing held for others');
  near(pf.income, 0, 'no income'); near(pf.realized, -2, 'fee booked'); near(pf.feesQty, 0.0001, 'fee quantity');
  assert.equal(pf.exact, '1.09990000');

  // Lightning wallet: amounts, the fee included, are typed in sats.
  const lnId = await page.evaluate(() => {
    const st = loadState();
    const w = lightningCreateWallet(st, 'btc', 'Phone', true);
    saveState(st);
    return w.id;
  });
  // Typed like a user: the script setter takes BTC, the keyboard takes sats.
  async function typeSats(type, date, typed, extra) {
    const before = await page.evaluate(() => JSON.stringify(loadState().trades));
    await page.evaluate(({ id, type, date, extra }) => {
      openPrefillTrade(id, true, type); syncTradeTypeUI();
      const d = document.getElementById('t-date'); d.value = date; d.dispatchEvent(new Event('change', { bubbles: true }));
      Object.keys(extra).forEach(k => { const e = document.getElementById(k); e.value = extra[k]; e.dispatchEvent(new Event('input', { bubbles: true })); });
    }, { id: lnId, type, date, extra: extra || {} });
    for (const id of Object.keys(typed)) {
      // The fee lives in the form's Details section, as a user finds it.
      if (!(await page.isVisible('#' + id))) await page.click('#trade-form details:has(#' + id + ') > summary');
      await page.fill('#' + id, typed[id]);
    }
    await page.click('#t-submit');
    await page.waitForFunction((b) => !tradeSubmitBusy && JSON.stringify(loadState().trades) !== b, before, { timeout: 20000 })
      .catch(async () => { throw new Error('not saved: ' + await page.evaluate(() => document.getElementById('t-error').textContent)); });
    await page.waitForFunction(() => !document.getElementById('trade-dialog').open);
  }
  await typeSats('income', '2025-05-01', { 't-qty': '10000' }, { 't-total': '3' });
  await typeSats('custody-in', '2025-05-02', { 't-qty': '2000' });
  await typeSats('custody-out', '2025-05-03', { 't-qty': '2000', 't-custodyfee': '5' });
  const lnOut = (await byType('custody-out')).find(t => t.accountId === lnId);
  assert.equal(Number(lnOut.qty), 0.00002, 'sats stored as BTC');
  assert.equal(Number(lnOut.networkFee), 0.00000005, 'the fee is in sats too');
  const lnBal = await page.evaluate((id) => String(lightningBalanceAt(loadState().trades, id, null)), lnId);
  assert.equal(lnBal, String(9995n * 1000n), 'wallet keeps 10,000 sats less the 5-sat fee (msat)');

  assert.deepEqual(errors, []);
  await browser.close();
  server.close();
  console.log('browser-custody: OK');
})().catch(e => { console.error(e); process.exit(1); });
