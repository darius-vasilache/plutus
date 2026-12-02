#!/usr/bin/env node
'use strict';
// The public price archive is read per asset: the index, then only the
// files of the assets asked for, each once per session (the single
// multi-megabyte daily.json used to be downloaded on every page load). An
// asset the index does not list is answered without a request. When the
// per-asset layout is not published yet (index 404), daily.json is read as
// before; when GitHub's raw host is out of reach, the jsDelivr mirror of the
// same branch answers. The app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource({ withChart: true });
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
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('unset')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: v => v, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const DAY = 86400000;
const close = iso => Math.floor(Date.parse(iso + 'T00:00:00Z') / DAY) * DAY + DAY - 1;
const btcRows = [[close('2024-03-01'), 61000, 2, ['coinbase', 'kraken']], [close('2024-03-02'), 62000, 2, ['coinbase', 'kraken']]];
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const RAW = 'https://raw.githubusercontent.com/inoculens/plutus/market-history/market-history/';
const CDN = 'https://cdn.jsdelivr.net/gh/inoculens/plutus@market-history/market-history/';
function reset() {
  C.histNetReset();
  vm.runInContext('plutusArchiveIndexPromise = null; plutusArchiveAssetPromises = {}; netWorthPublicArchivePromise = null;', C);
}
const day = iso => Date.parse(iso + 'T00:00:00Z');

(async () => {
  // 1. Per-asset layout: index + only the asked asset, each once.
  reset();
  let asked = [];
  C.fetch = url => {
    asked.push(url);
    if (url === RAW + 'assets/index.json') return json(200, { schema: 1, kind: 'index', currency: 'USD', assets: { BTC: { days: 2 }, ETH: { days: 9 } } });
    if (url === RAW + 'assets/BTC.json') return json(200, { schema: 1, symbol: 'BTC', points: btcRows });
    return json(404, {});
  };
  const s1 = await C.fetchPlutusDailyCryptoSeries('BTC', day('2024-03-01'), day('2024-03-02'));
  assert.deepEqual(s1.points.map(p => p.price), [61000, 62000]);
  await C.fetchPlutusDailyCryptoSeries('btc', day('2024-03-01'), day('2024-03-01'));
  assert.deepEqual(asked, [RAW + 'assets/index.json', RAW + 'assets/BTC.json'], 'index once, the asset once, never daily.json');
  // Not in the index: no request, a clean "no history".
  await assert.rejects(C.fetchPlutusDailyCryptoSeries('DOGE', day('2024-03-01'), day('2024-03-02')), /has no daily history/);
  assert.equal(asked.length, 2, 'an unlisted asset costs no request');

  // 2. Per-asset layout not published yet: daily.json as before.
  reset();
  asked = [];
  C.fetch = url => {
    asked.push(url);
    if (url === RAW + 'daily.json') return json(200, { schema: 1, currency: 'USD', assets: { BTC: { points: btcRows } } });
    return json(404, {});
  };
  const s2 = await C.fetchPlutusDailyCryptoSeries('BTC', day('2024-03-01'), day('2024-03-02'));
  assert.equal(s2.points.length, 2);
  assert.deepEqual(asked, [RAW + 'assets/index.json', RAW + 'daily.json'], 'a 404 is final: no mirror asked for a file that is not published');

  // 3. GitHub raw out of reach: the jsDelivr mirror answers.
  reset();
  asked = [];
  C.fetch = url => {
    asked.push(url);
    if (url.startsWith(RAW)) return Promise.reject(new Error('blocked'));
    if (url === CDN + 'assets/index.json') return json(200, { schema: 1, kind: 'index', assets: { BTC: { days: 2 } } });
    if (url === CDN + 'assets/BTC.json') return json(200, { schema: 1, symbol: 'BTC', points: btcRows });
    return json(404, {});
  };
  const s3 = await C.fetchPlutusDailyCryptoSeries('BTC', day('2024-03-01'), day('2024-03-02'));
  assert.equal(s3.points.length, 2, 'served by the mirror');
  assert.ok(asked.includes(CDN + 'assets/BTC.json'));

  // 4. Per-record quotes read the same per-asset file.
  reset();
  asked = [];
  C.fetch = url => {
    asked.push(url);
    if (url === RAW + 'assets/index.json') return json(200, { schema: 1, kind: 'index', assets: { BTC: { days: 2 } } });
    if (url === RAW + 'assets/BTC.json') return json(200, { schema: 1, symbol: 'BTC', points: btcRows });
    return Promise.reject(new Error('offline'));
  };
  assert.equal(await C.fetchArchiveHistory('BTC', '2024-03-02', 'USD'), 62000);
  assert.ok(!asked.some(u => u.endsWith('daily.json')));

  console.log('archive per-asset checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
