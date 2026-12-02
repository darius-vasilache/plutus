#!/usr/bin/env node
'use strict';
// Imports and stored data stay whole and deterministic: an invalid Lightning
// wallet block refuses the file (it used to turn the wallet into a plain BTC
// account silently); records without a string id get one derived from their
// content, the same on every device and reload (random ids would make two
// devices disagree about the same data); an account without a creation date
// no longer gets "now" on every load (which changed the sync fingerprint on
// each reload); ids from uid() never collide, even in one millisecond with a
// broken random source; CSV cells with a bare carriage return are quoted.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const store = new Map();
const noop = () => {};
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: v => v, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const settings = { mainCurrency: 'EUR', costMethod: 'fifo', assetLedgers: true, dateFormat: 'DD/MM/YYYY' };
const btc = { id: 'btc', name: 'BTC', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' };
const file = (accounts, trades) => JSON.stringify({ app: 'inoculens-plutus', version: 2, exportedAt: '2025-01-01T00:00:00.000Z', settings, accounts, trades, priceOverrides: {} });
const buy = (extra) => Object.assign({ type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.1, total: 3000, currency: 'EUR', date: '2025-02-01' }, extra || {});

// 1. Invalid Lightning wallet block: the whole file is refused.
const wallet = { id: 'ln', name: 'LN', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z', lightning: { parentId: 'nope', channels: 'bad' } };
assert.throws(() => C.importState(file([btc, wallet], []), { dryRun: true }), /invalid Lightning wallet for account ln/);

// 2. Records without a string id get a deterministic one.
const trades = [buy(), buy(), buy({ id: 7 }), buy({ id: 'keep', qty: 0.2 }), buy({ qty: 0.3 })];
const a = C.importState(file([btc], trades), { dryRun: true });
const b = C.importState(file([btc], trades), { dryRun: true });
const ids = a.trades.map(t => t.id);
assert.ok(ids.every(id => typeof id === 'string' && id.length > 0), 'every record has a string id');
assert.equal(new Set(ids).size, ids.length, 'ids are unique (identical records too)');
assert.deepEqual(b.trades.map(t => t.id), ids, 'the same file gives the same ids');
assert.equal(a.trades[2].id, '7', 'a numeric id keeps its value as text');
assert.equal(a.trades[3].id, 'keep');
// Stored data without ids reads the same ids on every fresh parse.
store.set('inoculens.v2', JSON.stringify({ settings, accounts: [btc], trades: [buy(), buy({ qty: 0.4 })], priceOverrides: {} }));
const first = C.loadState().trades.map(t => t.id);
vm.runInContext('stateCache = null;', C);
assert.deepEqual(C.loadState().trades.map(t => t.id), first, 'reloads agree');
assert.ok(first.every(Boolean));

// 3. No creation date: a fixed stand-in, so the sync fingerprint is stable.
store.set('inoculens.v2', JSON.stringify({ settings, accounts: [{ id: 'x', name: 'X', ticker: 'ETH', kind: 'crypto' }], trades: [], priceOverrides: {} }));
vm.runInContext('stateCache = null;', C);
const h1 = C.syncCurrentHash();
vm.runInContext('stateCache = null;', C);
const h2 = C.syncCurrentHash();
assert.equal(h1, h2, 'the same stored data always hashes the same');
assert.equal(C.loadState().accounts[0].createdAt, '1970-01-01T00:00:00.000Z');

// 4. uid(): unique in a tight loop even when the random source returns zeros.
const many = new Set();
for (let i = 0; i < 5000; i++) many.add(C.uid());
assert.equal(many.size, 5000, 'no collisions');
for (const id of [...many].slice(0, 50)) assert.ok(C.isValidAccountId(id), 'valid id: ' + id);

// 5. CSV: a bare carriage return is quoted, so it cannot split a row.
assert.equal(C.csvEsc('a\rb'), '"a\rb"');
assert.equal(C.csvEsc('plain'), 'plain');

console.log('import and data fix checks passed');
