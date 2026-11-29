#!/usr/bin/env node
'use strict';
// Today's fiat rates for live conversions (fetchSpotFxRate): live venue
// markets first, then five daily services on separate domains, in order of
// preference but asked at once; stale daily rates and failures are never
// used or cached.

const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource();
const noop = () => {};

function createApp(fetchImpl) {
  const store = new Map();
  const el = () => new Proxy(function () {}, {
    get: (target, key) => key === 'style' ? {} : key === 'classList'
      ? { add: noop, remove: noop, toggle: noop, contains: () => false }
      : key === 'querySelectorAll' ? () => [] : key === 'querySelector' ? () => null : noop,
    set: () => true,
    apply: () => el()
  });
  const context = {
    console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
    localStorage: {
      getItem: key => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key)
    },
    document: {
      getElementById: () => null, addEventListener: noop, querySelector: () => null,
      querySelectorAll: () => [], createElement: () => el(), body: el(),
      documentElement: el(), readyState: 'loading'
    },
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' },
    addEventListener: noop, fetch: fetchImpl,
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop, Event: function () {},
    crypto: { getRandomValues: value => value, subtle: {} },
    history: { pushState: noop, replaceState: noop },
    performance: { now: () => 0 }
  };
  context.window = context;
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(src, context, { filename: 'app-scripts.js' });
  return context;
}

const ok = body => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
const down = () => Promise.resolve({ ok: false, status: 451 });
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const DAILY = {
  ecb: url => {
    const m = /^https:\/\/api\.frankfurter\.dev\/v2\/providers\/ecb\/rate\/usd\/([a-z]{3})\?date=/.exec(url);
    return m && ok({ date: daysAgo(2), base: 'USD', quote: m[1].toUpperCase(), rate: m[1] === 'eur' ? 0.91 : 0.84 });
  },
  erapi: url => url === 'https://open.er-api.com/v6/latest/USD' &&
    ok({ result: 'success', base_code: 'USD', time_last_update_unix: Math.floor(Date.now() / 1000) - 3600, rates: { EUR: 0.92 } }),
  pages: url => url === 'https://latest.currency-api.pages.dev/v1/currencies/usd.json' && ok({ date: today(), usd: { eur: 0.93 } }),
  jsdelivr: url => url === 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json' &&
    ok({ date: today(), usd: { eur: 0.94 } }),
  floatrates: url => url === 'https://www.floatrates.com/daily/usd.json' &&
    ok({ eur: { code: 'EUR', rate: '0.95', date: new Date().toUTCString() } })
};
const answer = (names, extra) => url => {
  if (extra) { const e = extra(url); if (e) return e; }
  for (const n of names) { const hit = DAILY[n](url); if (hit) return hit; }
  return down();
};
const spot = (app, to) => app.fetchSpotFxRate(app.todayStr(), 'USD', to || 'EUR');

async function main() {
  const keepAlive = setInterval(noop, 50);

  // 1. Live venue markets win: Kraken EUR/USD and Coinbase's rate agree.
  {
    const app = createApp(answer(['ecb'], url => {
      if (url.startsWith('https://api.kraken.com/0/public/Ticker')) {
        return ok({ error: [], result: { ZEURZUSD: { c: ['1.10000'] }, ZGBPZUSD: { c: ['1.25'] } } });
      }
      if (url === 'https://api.coinbase.com/v2/exchange-rates?currency=USD') {
        return ok({ data: { rates: { EUR: String(1 / 1.1), GBP: String(1 / 1.25), RON: '4.9' } } });
      }
      return null;
    }));
    const eur = await spot(app);
    assert.ok(Math.abs(eur.rate - 1 / 1.1) < 1e-9, 'live EUR rate (' + eur.rate + ')');
    assert.match(eur.source, /^Live \(.*Kraken.*\)$/);
    const ron = await spot(app, 'RON');
    assert.ok(Math.abs(ron.rate - 4.9) < 1e-9, 'RON from the venue that lists it');
    const chf = await spot(app, 'CHF');
    assert.equal(chf.source, 'ECB', 'a pair no venue answered falls back to the daily services');
  }

  // 2. Daily services keep their order of preference even when a later one
  //    answers first.
  {
    const app = createApp(url => {
      if (DAILY.ecb(url)) return new Promise(res => setTimeout(() => res(DAILY.ecb(url)), 80));
      return answer(['erapi', 'pages', 'jsdelivr', 'floatrates'])(url);
    });
    const r = await spot(app);
    assert.deepEqual([r.rate, r.source], [0.91, 'ECB']);
  }

  // 3. Each daily service on its own is enough.
  for (const [name, rate, label] of [['erapi', 0.92, 'ExchangeRate-API'], ['pages', 0.93, 'Currency-API'],
    ['jsdelivr', 0.94, 'Currency-API (jsDelivr)'], ['floatrates', 0.95, 'FloatRates']]) {
    const r = await spot(createApp(answer([name])));
    assert.deepEqual([r.rate, r.source], [rate, label], name + ' alone');
  }

  // 4. A stale daily rate (an old CDN copy) is skipped, never used as today's.
  {
    const app = createApp(answer(['jsdelivr'], url =>
      url === 'https://latest.currency-api.pages.dev/v1/currencies/usd.json' && ok({ date: daysAgo(12), usd: { eur: 0.5 } })));
    const r = await spot(app);
    assert.equal(r.source, 'Currency-API (jsDelivr)', 'the 12-day-old copy is skipped');
  }

  // 5. One answer is shared by every conversion of a refresh; a failure is
  //    not remembered, so the next call asks again.
  {
    let calls = 0;
    let up = false;
    const app = createApp(url => { calls++; return up ? answer(['erapi'])(url) : Promise.reject(new TypeError('offline')); });
    await assert.rejects(spot(app), /fx-unavailable/);
    up = true;
    const before = calls;
    const [a, b] = await Promise.all([spot(app), spot(app)]);
    assert.equal(a.rate, 0.92);
    assert.equal(b.rate, 0.92);
    const used = calls - before;
    await spot(app);
    assert.equal(calls - before, used, 'a cached rate costs no request');
  }

  clearInterval(keepAlive);
  completed = true;
  console.log('spot FX source checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) {
    console.error('spot FX source test exited before completing');
    process.exitCode = 1;
  }
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
