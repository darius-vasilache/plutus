#!/usr/bin/env node
'use strict';
// Lightning: msat precision (BTC's exact grid is 11 decimals; on-chain entry
// stays at satoshis), sats units for Lightning wallets.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
function createApp() {
  const store = new Map();
  const C = {
    console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date, Intl,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
    fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: a => a, subtle: {} },
    history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
  };
  C.window = C; C.self = C; C.globalThis = C;
  vm.createContext(C);
  vm.runInContext(src, C, { filename: 'app-scripts.js' });
  return C;
}
const C = createApp();
const acc = (id, ticker, extra) => Object.assign({ id, name: id, ticker, kind: 'crypto', createdAt: '2026-01-01T00:00:00.000Z' }, extra || {});
const onchain = acc('btc', 'BTC');
const ln = acc('ln', 'BTC', { lightning: { parentId: 'btc' } });

// --- Precision: grid vs entry ---
assert.equal(C.qtyDecimals('BTC'), 11, 'BTC balances run on a msat grid');
assert.equal(C.qtyEntryDecimals('BTC'), 8, 'on-chain BTC entry stays at satoshis');
assert.equal(C.qtyEntryDecimals('BTC', onchain), 8);
assert.equal(C.qtyEntryDecimals('BTC', ln), 11, 'Lightning wallets accept msat');
assert.equal(C.qtyEntryDecimals('ETH', ln), 18, 'the Lightning widening is BTC-only');
assert.equal(C.isLightningAccount(ln), true);
assert.equal(C.isLightningAccount(onchain), false);
assert.equal(C.isLightningAccount(acc('x', 'ETH', { lightning: { parentId: 'btc' } })), false, 'only BTC accounts are Lightning wallets');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC'), true, 'on-chain BTC still rejects sub-satoshi');
assert.equal(C.qtyOverPrecise('0.123456789', 'BTC', onchain), true);
assert.equal(C.qtyOverPrecise('0.12345678901', 'BTC', ln), false, 'msat fits a Lightning wallet');
assert.equal(C.qtyOverPrecise('0.123456789012', 'BTC', ln), true, 'below a msat is still too precise');
assert.match(C.qtyPrecisionError('BTC'), /BTC allows at most 8 decimals/);
assert.match(C.qtyPrecisionError('BTC', ln), /millisats/);
assert.equal(C.qtyOffGrid('0.12345678901', 'BTC'), false, 'stored msat amounts are on the grid');
assert.equal(C.qtyOffGrid('0.123456789012', 'BTC'), true);

// Every 8-decimal amount sits on the 11-decimal grid exactly.
assert.equal(C.exactScaledOf('0.00001726', 11), 1726000n);
assert.equal(C.exactQtyValue('0.1', 'BTC'), 0.1, 'stored shapes stay numbers when they round-trip');
assert.equal(C.exactQtyValue('0.00012345678', 'BTC'), 0.00012345678);

// --- Display: satoshis, msat only when present ---
assert.equal(C.qtyDisplayTrim('0.10000000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.10000000', 'BTC'), '0.10000000');
assert.equal(C.qtyDisplayTrim('0.00012345678', 'BTC'), '0.00012345678');
assert.equal(C.btcFixedText(1), '1.00000000');
assert.equal(C.btcFixedText('-0.00000000001'), '-0.00000000001');
assert.equal(C.fmtQty(0.1, 'BTC').replace(/[^0-9.]/g, ''), '0.10000000');
assert.equal(C.fmtQty(0.00012345678, 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');
assert.equal(C.fmtQty('0.00012345678', 'BTC').replace(/[^0-9.]/g, ''), '0.00012345678');

// --- Sats units ---
assert.equal(C.satsToBtc('1234.567'), 0.00001234567);
assert.equal(C.satsToBtc('100000000'), 1);
assert.equal(C.satsToBtc('1'), 1e-8);
assert.equal(C.satsToBtc('abc'), null);
assert.equal(C.satsOverPrecise('1.234'), false);
assert.equal(C.satsOverPrecise('1.2345'), true);
assert.equal(C.satsOverPrecise('1.2340'), false, 'trailing zeros are not precision');
assert.equal(C.btcToSatsText(0.00001234567), '1234.567');
assert.equal(C.btcToSatsText('0.00001'), '1000');
assert.equal(C.btcToMsat(0.00001234567), 1234567n);
const plain = s => s.replace(/[\s  ,]/g, '');
assert.equal(plain(C.fmtSats(0.00001234567)), '1234.567sats');
assert.equal(plain(C.fmtSats(0.0001)), '10000sats', 'whole sats print without decimals');
assert.equal(plain(C.fmtSats('0.000000015')), '1.5sats', 'msat digits are trimmed');
assert.equal(plain(C.fmtSats(-0.00000001)), '-1sats');
assert.equal(plain(C.fmtSats(0.00001, true)), '1000');
assert.equal(C.fmtSats('x'), '—');
// Round trip: sats text -> BTC -> sats text is exact at every msat.
for (const s of ['0.001', '1', '21.5', '999999.999', '2100000000000000']) {
  assert.equal(C.btcToSatsText(C.satsToBtc(s)), s.replace(/\.?0+$/, m => m.includes('.') ? '' : m));
}

console.log('lightning tests passed');
