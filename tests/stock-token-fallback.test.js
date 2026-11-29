#!/usr/bin/env node
'use strict';
// Stock prices when every official stock source is blocked: tokenized
// shares on crypto exchanges stand in, only for verified markets, only
// after CNBC / Yahoo / Backed / Kraken, and never from a stale market.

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
const down = () => Promise.resolve({ ok: false, status: 403 });
const ECB = url => url.startsWith('https://api.frankfurter.dev/v2/providers/ecb/rate/usd/eur?date=') &&
  ok({ date: new Date().toISOString().slice(0, 10), base: 'USD', quote: 'EUR', rate: 0.9 });
const TOKENS = url => {
  if (url.startsWith('https://data-api.binance.vision/api/v3/ticker/24hr?type=MINI&symbols=') && url.includes('AAPLBUSDT')) {
    return ok([{ symbol: 'AAPLBUSDT', lastPrice: '201', closeTime: Date.now() }]);
  }
  if (url === 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=AAPLX_USDT') return ok([{ currency_pair: 'AAPLX_USDT', last: '200' }]);
  if (url === 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=AAPLON_USDT') return ok([{ currency_pair: 'AAPLON_USDT', last: '200.4' }]);
  return null;
};
const feed = (...parts) => url => { for (const p of parts) { const r = p(url); if (r) return r; } return down(); };

async function main() {
  const keepAlive = setInterval(noop, 50);

  // 1. CNBC, Yahoo and its relays, Backed and Kraken all refuse: the token
  //    markets price the share (median of three issuers), at the ECB rate.
  {
    const app = createApp(feed(TOKENS, ECB));
    const usd = await app.refreshAllPrices(['AAPL'], 'USD', { AAPL: 'stock' });
    assert.equal(usd.AAPL, 200.4, 'median of the Gate xStock, Gate Ondo and Binance token');
    const eur = await createApp(feed(TOKENS, ECB)).refreshAllPrices(['AAPL'], 'EUR', { AAPL: 'stock' });
    assert.ok(Math.abs(eur.AAPL - 200.4 * 0.9) < 1e-9, 'converted at the ECB rate');
    assert.ok(Math.abs(await createApp(feed(TOKENS, ECB)).fetchLivePrice('AAPL', 'USD', 'stock') - 200.4) < 1e-9,
      'the single-symbol path uses the same fallback');
  }

  // 2. An official quote always wins over the tokens.
  {
    let tokenCalls = 0;
    const app = createApp(feed(url => {
      if (url.startsWith('https://quote.cnbc.com/')) {
        return ok({ FormattedQuoteResult: { FormattedQuote: [{ code: 0, symbol: 'AAPL', last: '199.5', currencyCode: 'USD' }] } });
      }
      if (TOKENS(url)) { tokenCalls++; return TOKENS(url); }
      return null;
    }));
    assert.equal((await app.refreshAllPrices(['AAPL'], 'USD', { AAPL: 'stock' })).AAPL, 199.5);
    assert.equal(tokenCalls, 0, 'no token request when CNBC answered');
  }

  // 3. Unverified tickers are never priced from a same-named token (Gate's
  //    "V" token is another asset), and a halted Binance market is stale.
  {
    let asked = 0;
    const app = createApp(url => { if (/gateio|binance/.test(url)) asked++; return down(); });
    assert.equal((await app.refreshAllPrices(['V'], 'USD', { V: 'stock' })).V, null);
    assert.equal(asked, 0, 'no token market is asked for an unlisted ticker');
    const stale = createApp(feed(url => url.includes('binance') &&
      ok([{ symbol: 'AAPLBUSDT', lastPrice: '201', closeTime: Date.now() - 3 * 3600000 }])));
    assert.equal((await stale.refreshAllPrices(['AAPL'], 'USD', { AAPL: 'stock' })).AAPL, null,
      'a token market without trades for hours is not a live price');
  }

  clearInterval(keepAlive);
  completed = true;
  console.log('stock token fallback checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) {
    console.error('stock token fallback test exited before completing');
    process.exitCode = 1;
  }
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
