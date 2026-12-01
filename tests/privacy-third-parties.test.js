#!/usr/bin/env node
'use strict';
// What third parties may learn. (1) Crypto history for the net worth chart
// never goes through a public CORS relay (allorigins, codetabs, corsproxy):
// a relay would learn which coins are held and for how long. (2) While Google
// Analytics runs, page titles carry no account name and page addresses no
// account id or query (an OAuth code); without analytics the tab title still
// names the open account.
const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource({ withChart: true });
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
  console, setTimeout: (fn) => { Promise.resolve().then(fn); return 1; }, clearTimeout: noop, setInterval: noop,
  Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  },
  document: {
    title: '', getElementById: () => null, addEventListener: noop, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading',
    head: { appendChild: noop }, getElementsByTagName: () => [{ appendChild: noop }], cookie: ''
  },
  navigator: { userAgent: 'node' },
  location: { hash: '', href: 'https://plutus.example/account/t9secret?code=abc#x', pathname: '/account/t9secret', origin: 'https://plutus.example', protocol: 'https:', host: 'plutus.example', search: '?code=abc' },
  addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: value => value, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C;
C.self = C;
C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

(async () => {
  // (1) Crypto chart history: every source down, still no relay contacted.
  const asked = [];
  C.fetch = url => { asked.push(String(url)); return Promise.reject(new Error('offline')); };
  const now = Date.UTC(2025, 5, 1);
  for (const [start, end] of [[now - 3 * 86400000, now], [now - 400 * 86400000, now]]) {
    try { await C.fetchNetWorthHistorySeries('BTC', 'crypto', 'EUR', start, end); } catch (e) { /* sources down */ }
    try { await C.fetchNetWorthHistorySeries('XMR', 'crypto', 'EUR', start, end); } catch (e) { /* sources down */ }
  }
  assert.ok(asked.length > 0, 'the chart did ask its direct sources');
  const relayed = asked.filter(u => /allorigins|codetabs|corsproxy/.test(u));
  assert.deepEqual(relayed, [], 'crypto history must never go through a CORS relay');
  // Per-record crypto quotes neither.
  asked.length = 0;
  await C.fetchHistoricalPrice('BTC', '2024-02-02', 'EUR', 'crypto');
  assert.ok(asked.length > 0);
  assert.deepEqual(asked.filter(u => /allorigins|codetabs|corsproxy/.test(u)), []);

  // (2) Analytics off: the tab title names the account.
  const acc = { id: 't9secret', name: 'Savings at Bank X', ticker: 'EUR', kind: 'cash' };
  assert.match(C.routeTitleFor(acc), /Savings at Bank X/);
  assert.equal(C.consentAnalyticsActive(), false);

  // Analytics on: fixed title, address without the account id or the query.
  store.set('inoculens.consent.v1', JSON.stringify({ choice: 'accepted', at: '2025-01-01T00:00:00.000Z' }));
  C.dataLayer = [];
  C.consentLoadGA();
  assert.equal(C.consentAnalyticsActive(), true);
  assert.equal(C.routeTitleFor(acc), 'INOCULENS PLUTUS', 'no account name in the title Google receives');
  assert.equal(C.consentSafeLocation(), 'https://plutus.example/account');
  const entries = C.dataLayer.map(a => Array.prototype.slice.call(a));
  const config = entries.find(a => a[0] === 'config');
  assert.ok(config, 'GA configured');
  assert.equal(config[2].page_title, 'INOCULENS PLUTUS');
  assert.equal(config[2].page_location, 'https://plutus.example/account');
  const set = entries.find(a => a[0] === 'set');
  assert.ok(set && set[1].page_title === 'INOCULENS PLUTUS' && !/t9secret|code=/.test(set[1].page_location),
    'every later event keeps the safe title and address');
  const leaked = JSON.stringify(entries);
  assert.ok(!/Savings at Bank X|t9secret|code=abc/.test(leaked), 'nothing private reaches the GA queue');
  // A route change while analytics runs keeps it that way.
  C.dataLayer.length = 0;
  C.consentNoteRoute();
  assert.ok(!/t9secret|Savings/.test(JSON.stringify(C.dataLayer.map(a => Array.prototype.slice.call(a)))));

  console.log('privacy third-party checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
