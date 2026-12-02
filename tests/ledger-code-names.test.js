#!/usr/bin/env node
'use strict';
// Ledger codes are free text, so a code can be any name a plain JavaScript
// object already carries: "constructor", "toString", "valueOf",
// "hasOwnProperty", even "__proto__". Such a code must behave like any
// other: its records count in the tree (and nothing is written into the
// global Object), a code with no label never shows a built-in function as
// its label, deleting another ledger never touches its records, and a chart
// entry under that code survives storage. The app runs in a stubbed vm.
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
C.window = C;
C.self = C;
C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const NAMES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];
const ObjectInVm = vm.runInContext('Object', C);
const income = (id, code, total) => ({
  id, type: 'income', accountId: 'cash', symbol: 'EUR', qty: total, total, currency: 'EUR',
  date: '2024-01-02', ledger: code, fxLock: { pair: 'EUR/EUR', rate: 1, source: 'entry', interpolated: false }
});

// 1. The tree: each record counts under its own code; Object stays clean.
NAMES.forEach((code, i) => {
  const tree = C.ledgerTreeMulti([income('r' + i, code, 10 + i)], ['cash'], 'EUR', C.normalizeLedgerLabels({}), { cash: 'cash' });
  const node = tree.roots.find(n => n.code === code);
  assert.ok(node, code + ': the record shows under its code');
  assert.equal(node.own, 10 + i, code + ': its amount counts');
  assert.equal(node.label, code, code + ': no label means the code itself');
});
assert.equal(ObjectInVm.amount, undefined, 'nothing is written into the global Object');
assert.equal(ObjectInVm.count, undefined);

// 2. Labels: a code with no label has none; a charted one keeps its own.
const st = {
  settings: { mainCurrency: 'EUR', costMethod: 'fifo' },
  accounts: [{ id: 'cash', name: 'Cash', ticker: 'EUR', kind: 'cash', createdAt: '2024-01-01T00:00:00.000Z' }],
  trades: [income('a', '1000', 5)],
  priceOverrides: {}
};
NAMES.forEach(code => assert.equal(C.findLedgerLabel(st, 'cash', code), '', code + ': no built-in value as label'));
const chart = C.normalizeLedgerLabels(JSON.parse('{"__proto__":"Prototype fund","constructor":"Builders","1000":"Bank"}'));
assert.deepEqual(Object.keys(chart).sort(), ['1000', '__proto__', 'constructor'], 'every valid code survives normalization');
st.accounts[0].ledgers = chart;
assert.equal(C.findLedgerLabel(st, 'cash', 'constructor'), 'Builders');
assert.equal(C.findLedgerLabel(st, 'cash', '__proto__'), 'Prototype fund');
assert.equal(C.findLedgerLabel(st, 'cash', 'toString'), '');
const labeled = C.ledgerTreeMulti([income('b', '__proto__', 3)], ['cash'], 'EUR', chart, { cash: 'cash' });
assert.equal(labeled.roots.find(n => n.code === '__proto__').label, 'Prototype fund');

// 3. Storage round trip keeps the chart entry under that code.
C.saveState({
  settings: { mainCurrency: 'EUR', costMethod: 'fifo', ledgerLabels: { constructor: 'Default builders' } },
  accounts: [{ id: 'cash', name: 'Cash', ticker: 'EUR', kind: 'cash', createdAt: '2024-01-01T00:00:00.000Z', ledgers: chart }],
  trades: [income('c', 'constructor', 7), income('d', '1000', 8)],
  priceOverrides: {}
});
const back = C.loadState();
assert.equal(back.accounts[0].ledgers.__proto__, 'Prototype fund', 'a "__proto__" code is stored as data');
assert.equal(back.accounts[0].ledgers.constructor, 'Builders');
assert.equal(back.settings.ledgerLabels.constructor, 'Default builders');

// 4. Codes collected for a ledger delete never match built-in names.
assert.deepEqual([...C.ledgerAccountCodes(back, 'cash')].sort(), ['1000', '__proto__', 'constructor']);

console.log('ledger code name checks passed');
