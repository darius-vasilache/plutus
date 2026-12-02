#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const store = new Map();
const noop = () => {};
const el = () => new Proxy(function () {}, {
  get: (target, key) => key === 'style' ? {} : key === 'classList'
    ? { add: noop, remove: noop, toggle: noop, contains: () => false }
    : key === 'querySelectorAll' ? () => [] : key === 'querySelector' ? () => null : noop,
  set: () => true,
  apply: () => el()
});
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  },
  document: {
    getElementById: () => null, addEventListener: noop, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading'
  },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: value => value, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const day = '2024-01-02';
const receipt = { id: 'custody-in', type: 'custody-in', symbol: 'BTC', qty: '1.25000000', total: 0, currency: 'EUR', date: day, accountId: 'wallet' };
const handover = { id: 'custody-out', type: 'custody-out', symbol: 'BTC', qty: '0.25000000', total: 0, currency: 'EUR', date: '2024-01-03', accountId: 'wallet' };

async function run() {
  assert.ok(C.isValidImportTrade(receipt, ['wallet']));
  assert.ok(C.isValidImportTrade(handover, ['wallet']));
  const rows = C.computePortfolio([receipt], {}, 'average').byAccount.wallet;
  const pos = rows.get('BTC');
  assert.equal(pos.qtyHeld, 1.25);
  assert.equal(pos.ownedQty, 0);
  assert.equal(pos.custodyQty, 1.25);
  assert.equal(pos.marketValue, 0);
  assert.equal(pos.totalPL, 0);
  assert.equal(pos.income, 0);
  assert.equal(C.exactQtyHeldString([receipt], 'wallet', 'BTC'), '1.25000000');
  assert.equal(C.timelineOutflowShortfalls([receipt, handover]).length, 0);
  const tooMuch = Object.assign({}, handover, { qty: '1.50000000' });
  assert.equal(C.timelineOutflowShortfalls([receipt, tooMuch]).length, 1);
  // Custodied quantity is not spendable through ordinary sales or transfers.
  const ordinarySale = { id: 'sale', type: 'sell', symbol: 'BTC', qty: 0.5, total: 10, currency: 'EUR', date: '2024-01-03', accountId: 'wallet' };
  assert.equal(C.timelineOutflowShortfalls([receipt, ordinarySale]).length, 1);
  assert.equal(C.exactQtyHeldString([receipt, ordinarySale], 'wallet', 'BTC'), '1.25000000');

  // A custody handover fee is paid from owned inventory, not from custody.
  const ownBuy = { id: 'own-buy', type: 'buy', symbol: 'BTC', qty: '0.10000000', total: 1000, currency: 'EUR', fee: 0, date: '2024-01-01', accountId: 'wallet' };
  const feeHandover = Object.assign({}, handover, { id: 'fee-handover', date: '2024-01-04', networkFee: '0.00100000' });
  assert.ok(C.isValidImportTrade(feeHandover, ['wallet']));
  assert.equal(C.timelineOutflowShortfalls([ownBuy, receipt, feeHandover]).length, 0);
  assert.equal(C.timelineOutflowShortfalls([receipt, feeHandover]).length, 1, 'fee cannot be taken from custody funds');
  assert.equal(C.exactQtyHeldString([ownBuy, receipt, feeHandover], 'wallet', 'BTC'), '0.09900000');
  const feePortfolio = C.computePortfolio([ownBuy, receipt, feeHandover], {}, 'average');
  const feePosition = feePortfolio.byAccount.wallet.get('BTC');
  assert.equal(feePosition.qtyHeld, 0.099);
  assert.equal(feePosition.ownedQty, 0.099);
  assert.equal(feePosition.custodyQty, 0);
  assert.equal(feePosition.realized, -10);
  assert.equal(feePortfolio.totals.feesCryptoQty, 0.001);
  assert.equal(feePortfolio.totals.feesCryptoMain, 10);
  const fifoFeePortfolio = C.computePortfolio([ownBuy, receipt, feeHandover], {}, 'fifo');
  const fifoFeePosition = fifoFeePortfolio.byAccount.wallet.get('BTC');
  assert.equal(fifoFeePosition.qtyHeld, 0.099);
  assert.equal(fifoFeePosition.realized, -10);
  assert.equal(fifoFeePortfolio.totals.feesCryptoQty, 0.001);
  console.log('Third-party custody accounting tests passed.');
}
run().catch(err => { console.error(err); process.exitCode = 1; });
