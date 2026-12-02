#!/usr/bin/env node
'use strict';
// Background history fills on a large ledger: at most four requests in
// flight, a failing host is paused instead of hammered (network errors, 429
// and 5xx count; 404 does not), the cache keeps every quote the ledger needs
// (a ledger needing more than the old 800-entry cap refetched forever), a
// second paint asks the network for nothing, display-only buy/sell quotes are
// only fetched for the records on screen, the archive is asked before any
// per-day source, and a full storage gives way to the portfolio, never the
// other way round.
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
      const next = used() - (store.has(key) ? store.get(key).length : 0) + v.length;
      if (next > capacity) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
      store.set(key, v);
    },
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

const flush = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const DAY = 86400000;
const dayIso = i => new Date(Date.UTC(2014, 0, 1) + i * DAY).toISOString().slice(0, 10);
function reset() {
  C.histNetReset();
  vm.runInContext('histFailKeys = {}; histInflight = {}; histNeeded = dict(); histPriceCache = null; netWorthPublicArchivePromise = null; plutusArchiveIndexPromise = null; plutusArchiveAssetPromises = {};', C);
  store.clear();
  capacity = Infinity;
}
function candleFor(url) {
  const u = new URL(url);
  const t = Math.floor(Date.parse(u.searchParams.get('start')) / 1000);
  return { ok: true, status: 200, json: () => Promise.resolve([[t, 1, 2, 1, 1.5, 10]]) };
}

(async () => {
  // 1. At most four requests in flight; the rest wait their turn.
  reset();
  const pending = [];
  C.fetch = url => new Promise(resolve => pending.push({ url, resolve }));
  const all = [];
  for (let i = 0; i < 10; i++) all.push(C.histNetFetch('https://a.test/x' + i));
  assert.equal(pending.length, 4, 'four requests start, six wait');
  pending[0].resolve({ ok: true, status: 200 });
  await flush();
  assert.equal(pending.length, 5, 'a settled request lets the next one start');
  let resolved = 1;
  while (resolved < pending.length) {
    pending.slice(resolved).forEach(p => p.resolve({ ok: true, status: 200 }));
    resolved = pending.length;
    await flush();
    assert.ok(pending.length - resolved <= 4, 'never more than four in flight');
  }
  await Promise.all(all);
  assert.equal(pending.length, 10, 'every queued request ran');

  // 2. Three failures in a row pause the host; other hosts are unaffected.
  reset();
  let calls = 0;
  C.fetch = url => { calls++; return url.includes('down.test') ? Promise.reject(new Error('offline')) : Promise.resolve({ ok: true, status: 200 }); };
  for (let i = 0; i < 3; i++) await assert.rejects(C.histNetFetch('https://down.test/q'));
  assert.equal(calls, 3);
  await assert.rejects(C.histNetFetch('https://down.test/q'), /host-paused/);
  assert.equal(calls, 3, 'a paused host is not asked');
  await C.histNetFetch('https://up.test/q');
  assert.equal(calls, 4, 'another host still answers');
  assert.ok(C.histHostPauseLeft('down.test') > 0);
  vm.runInContext("histHostState['down.test'].pausedUntil = 0;", C);
  await assert.rejects(C.histNetFetch('https://down.test/q'), /offline/);
  assert.equal(calls, 5, 'after the pause the host is asked again');

  // 3. 429 and 5xx count as host failures; 404 proves the host is up.
  reset();
  calls = 0;
  let status = 429;
  C.fetch = () => { calls++; return Promise.resolve({ ok: status < 400, status }); };
  for (let i = 0; i < 3; i++) assert.equal((await C.histNetFetch('https://limited.test/q')).status, 429);
  await assert.rejects(C.histNetFetch('https://limited.test/q'), /host-paused/);
  status = 404;
  for (let i = 0; i < 5; i++) assert.equal((await C.histNetFetch('https://missing.test/q')).status, 404);
  assert.equal(C.histHostPaused('missing.test'), false, '404 is an answer, not a failure');

  // 4. A ledger that needs more quotes than HISTCACHE_MAX: everything it needs
  //    is kept, and a second paint asks the network for nothing.
  reset();
  calls = 0;
  const N = 6500;
  C.fetch = url => {
    calls++;
    if (url.includes('api.exchange.coinbase.com')) return Promise.resolve(candleFor(url));
    return Promise.reject(new Error('offline'));
  };
  const transfers = [];
  for (let i = 0; i < N; i++) {
    const sym = i % 2 ? 'BTC' : 'ETH';
    transfers.push({ id: 'x' + i, type: 'transfer', accountId: 'a', symbol: sym, qty: 1, networkFee: 0.001, date: dayIso(Math.floor(i / 2)) });
  }
  assert.equal(await C.ensureHistoricalExec(transfers, 'USD', {}), true);
  const firstRun = calls;
  assert.ok(firstRun >= N, 'every quote fetched once (got ' + firstRun + ')');
  const cache = JSON.parse(store.get('inoculens.histcache.v2'));
  assert.equal(cache.v, 2, 'compact v2 format on disk');
  assert.equal(Object.keys(cache.e).length, N, 'all needed quotes survive the cap');
  calls = 0;
  assert.equal(await C.ensureHistoricalExec(transfers, 'USD', {}), false);
  assert.equal(calls, 0, 'second paint: no network at all');
  // Reload from disk: still complete.
  vm.runInContext('histPriceCache = null;', C);
  assert.ok(C.getHistCached('BTC', dayIso(0), 'USD', 'crypto'), 'reloaded from the v2 file');

  // 5. Unneeded entries are evicted oldest first, needed ones never.
  reset();
  const big = {};
  for (let i = 0; i < 7000; i++) big['OLD' + i + '|2020-01-01|USD|crypto'] = { price: 1, source: 'history', interpolated: false, at: i };
  vm.runInContext('histPriceCache = null;', C);
  store.set('inoculens.histcache.v1', JSON.stringify(big)); // legacy file migrates
  C.loadHistCache();
  assert.equal(store.has('inoculens.histcache.v1'), false, 'v1 file migrated away');
  C.histNoteNeeded('OLD0|2020-01-01|USD|crypto');
  C.saveHistCache();
  const kept = JSON.parse(store.get('inoculens.histcache.v2')).e;
  assert.equal(Object.keys(kept).length, C.HISTCACHE_MAX);
  assert.ok(kept['OLD0|2020-01-01|USD|crypto'], 'the oldest entry stays because it is needed');
  assert.ok(kept['OLD6999|2020-01-01|USD|crypto'], 'the newest unneeded entry stays');
  assert.ok(!kept['OLD1|2020-01-01|USD|crypto'], 'old unneeded entries go first');

  // 6. Buy/sell quotes are display-only: fetched only when the caller passes
  //    the records on screen.
  reset();
  const asked = [];
  C.fetch = url => { asked.push(url); return url.includes('coinbase') ? Promise.resolve(candleFor(url)) : Promise.reject(new Error('offline')); };
  const buys = [{ id: 'b1', type: 'buy', accountId: 'a', symbol: 'BTC', qty: 1, total: 10, currency: 'USD', date: '2022-03-01' }];
  assert.equal(await C.ensureHistoricalExec(buys, 'USD', {}), false);
  assert.equal(asked.length, 0, 'a full-ledger fill skips buy/sell');
  assert.equal(await C.ensureHistoricalExec(buys, 'USD', {}, { display: true }), true);
  assert.ok(asked.some(u => u.includes('coinbase')), 'the on-screen fill fetches it');

  // 7. Crypto history asks the public archive before any per-day source.
  reset();
  asked.length = 0;
  C.fetch = url => { asked.push(url); return Promise.reject(new Error('offline')); };
  await C.fetchHistoricalCryptoPrice('BTC', '2022-03-02', 'USD');
  assert.ok(asked[0].includes('raw.githubusercontent.com'), 'archive first, got ' + asked[0]);
  assert.equal(asked.filter(u => u.includes('exchange.coinbase.com')).length, 1, 'Coinbase asked once, not twice');

  // 8. A full storage drops the rebuildable caches, then saves the portfolio.
  reset();
  store.set('inoculens.histcache.v2', 'x'.repeat(40000));
  store.set('inoculens.fxcache.v1', 'y'.repeat(40000));
  capacity = 100000;
  const st = C.defaultState();
  st.accounts.push({ id: 'acc1', name: 'N'.repeat(50000), ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' });
  C.saveState(st);
  assert.ok(store.get('inoculens.v2').includes('acc1'), 'the portfolio was saved');
  assert.equal(store.has('inoculens.histcache.v2'), false, 'price cache made room');
  capacity = 10;
  assert.throws(() => C.saveState(st), /storage-unavailable/, 'nothing left to free: the save still fails loudly');

  console.log('history fill guard checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
