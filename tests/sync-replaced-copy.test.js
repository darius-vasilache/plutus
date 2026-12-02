#!/usr/bin/env node
'use strict';
// A sync pull replaces the local data only after keeping it: the replaced
// state is stored as an ordinary backup file (Settings > Backups > Download
// copy from before the last pull) that Restore accepts, an empty device
// keeps nothing, Clear all data removes it, and when storage is full the
// copy gives way to saving the live portfolio. The app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const store = new Map();
let capacity = Infinity;
const used = () => [...store.values()].reduce((n, v) => n + v.length, 0);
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
    setItem: (key, value) => {
      const v = String(value);
      if (used() - (store.has(key) ? store.get(key).length : 0) + v.length > capacity) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
      store.set(key, v);
    },
    removeItem: key => store.delete(key)
  },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: v => v, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const acc = (id, name) => ({ id, name, ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' });
const buy = (id, accountId, qty) => ({ id, type: 'buy', accountId, symbol: 'BTC', qty, total: 1000, currency: 'EUR', date: '2025-02-01' });

// The local data and an incoming drive copy.
const local = { settings: { mainCurrency: 'EUR', costMethod: 'fifo', assetLedgers: true, dateFormat: 'DD/MM/YYYY' }, accounts: [acc('a1', 'Local wallet')], trades: [buy('t1', 'a1', 0.5)], priceOverrides: {} };
C.saveState(local);
const remote = JSON.parse(JSON.stringify(local));
remote.accounts[0].name = 'Drive wallet';
remote.trades.push(buy('t2', 'a1', 0.25));
const remotePlain = C.exportState(remote);

assert.equal(C.syncAdoptRemote(C.syncDefaultConfig(), remotePlain), 'pulled');
assert.equal(C.loadState().accounts[0].name, 'Drive wallet', 'the pull went through');
const kept = C.readReplacedCopy();
assert.ok(kept, 'the replaced data is kept');
const restored = C.parseImportedState(kept.backup);
assert.equal(restored.accounts[0].name, 'Local wallet', 'the kept file is a backup Restore accepts');
assert.equal(restored.trades.length, 1);
assert.equal(C.syncLastPullKeptCopy, true);

// An empty device has nothing to keep.
C.dropReplacedCopy();
C.saveState(C.defaultState());
C.syncAdoptRemote(C.syncDefaultConfig(), remotePlain);
assert.equal(C.readReplacedCopy(), null, 'nothing kept for an empty device');

// Clear all data removes it.
assert.ok(C.WIPE_LOCAL_KEYS.includes('inoculens.v2.replaced'));

// Full storage: the kept copy goes before a save of the live data fails.
store.clear();
C.saveState(local);
C.syncAdoptRemote(C.syncDefaultConfig(), remotePlain);
assert.ok(C.readReplacedCopy());
capacity = used() + 50;
const bigger = JSON.parse(JSON.stringify(remote));
bigger.accounts[0].name = 'X'.repeat(400);
C.saveState(bigger);
assert.equal(C.loadState().accounts[0].name.length, 400, 'the live portfolio was saved');
assert.equal(C.readReplacedCopy(), null, 'the kept copy made room');

console.log('sync replaced copy checks passed');
