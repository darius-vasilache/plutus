#!/usr/bin/env node
'use strict';
// Record search (account Trades header): every typed term must match the
// record; tx ids, amounts in several spellings, dates in ISO and display
// form, the type label, notes and the names of linked accounts all match;
// bookkeeping fields (internal id, timestamps, attachments) never do.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};
const store = new Map();
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, WeakMap, BigInt, JSON, Math, Date,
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

const names = { btc: 'BTC main', cold: 'Cold wallet' };
const nameById = id => names[id] || '';
const trades = [
  { id: 'aaa111', type: 'buy', accountId: 'btc', symbol: 'BTC', qty: 0.12, total: 1200.5, currency: 'EUR', fee: 1.25, date: '2025-12-12', txid: 'f00dCAFE42', note: '', createdAt: '2024-01-01T00:00:00.000Z', attachment: { name: 'receipt.pdf', type: 'application/pdf', data: 'data:application/pdf;base64,QUJD' } },
  { id: 'bbb222', type: 'sell', accountId: 'btc', symbol: 'BTC', qty: 0.05, total: 2400, currency: 'EUR', fee: 0, date: '2025-10-03', txid: 'deadbeef', note: 'birthday gift' },
  { id: 'ccc333', type: 'transfer', accountId: 'btc', symbol: 'BTC', qty: 0.3, date: '2025-11-20', outputs: [{ toAccountId: 'cold', qty: 0.2999 }], txid: '' }
];
const ids = q => Array.from(C.filterTradesBySearch(trades, q, nameById)).map(t => t.id).join(',');

assert.equal(ids(''), 'aaa111,bbb222,ccc333', 'an empty query keeps every record');
assert.equal(ids('   '), 'aaa111,bbb222,ccc333', 'whitespace is an empty query');
assert.equal(ids('cafe42'), 'aaa111', 'tx id substring, case-insensitive');
assert.equal(ids('DEADBEEF'), 'bbb222');
assert.equal(ids('1200.5'), 'aaa111', 'plain amount');
assert.equal(ids('1,200.50'), 'aaa111', 'grouped amount with cents');
assert.equal(ids('€1,200.50'), 'aaa111', 'currency sign is ignored');
assert.equal(ids('1200,50'), 'aaa111', 'decimal comma');
assert.equal(ids('2,400'), 'bbb222', 'grouped integer amount');
assert.equal(ids('0.2999'), 'ccc333', 'transfer output quantities are searchable');
assert.equal(ids('2025-12-12'), 'aaa111', 'ISO date');
assert.equal(ids('12/12/2025'), 'aaa111', 'day/month/year date');
assert.equal(ids('03.10.2025'), 'bbb222', 'dotted date');
assert.equal(ids('2025-1'), 'aaa111,bbb222,ccc333', 'date prefix');
assert.equal(ids('2025-11'), 'ccc333', 'year-month prefix');
assert.equal(ids('sell'), 'bbb222', 'type label');
assert.equal(ids('transfer cold'), 'ccc333', 'linked account names; all terms must match');
assert.equal(ids('sell 2025-12'), '', 'terms are combined with AND');
assert.equal(ids('BIRTHDAY'), 'bbb222', 'notes');
assert.equal(ids('aaa111'), '', 'the internal record id is not searched');
assert.equal(ids('2024-01-01'), '', 'creation timestamps are not searched');
assert.equal(ids('receipt'), '', 'attachments are not searched');
assert.equal(ids('QUJD'), '', 'attachment data is not searched');
assert.equal(ids('zzz'), '', 'no match');

// State is per account and cleared with the other per-account filters.
C.tradeSearchByAccount.btc = 'sell';
C.tradeSearchOpenByAccount.btc = true;
assert.equal(C.tradeSearchQueryFor('btc'), 'sell');
C.clearTradeTypeFilterState('btc');
assert.equal(C.tradeSearchQueryFor('btc'), '', 'clearing account filters clears its search');
assert.equal(Object.prototype.hasOwnProperty.call(C.tradeSearchOpenByAccount, 'btc'), false);

console.log('record-search: ok');
