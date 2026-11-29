#!/usr/bin/env node
'use strict';
// Live prices heal and stay current on their own: a refresh that leaves a
// price unknown schedules another on a backoff, a successful one schedules
// the periodic refresh, coming back online refreshes at once, and a hidden
// tab schedules nothing.

const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource();
const noop = () => {};

function createApp() {
  const store = new Map();
  const listeners = {};
  const el = () => new Proxy(function () {}, {
    get: (t, k) => k === 'style' ? {} : k === 'classList'
      ? { add: noop, remove: noop, toggle: noop, contains: () => false }
      : k === 'querySelectorAll' ? () => [] : k === 'querySelector' ? () => null : noop,
    set: () => true,
    apply: () => el()
  });
  const net = { up: false, calls: 0 };
  const doc = {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading', hidden: false,
    addEventListener: (type, fn) => { (listeners['doc:' + type] = listeners['doc:' + type] || []).push(fn); }
  };
  const C = {
    console, setTimeout, clearTimeout, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: doc,
    navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' },
    addEventListener: (type, fn) => { (listeners['win:' + type] = listeners['win:' + type] || []).push(fn); },
    fetch: url => {
      net.calls++;
      if (net.up && url.startsWith('https://api.kraken.com/0/public/Ticker')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ error: [], result: { XXBTZUSD: { c: ['60000'] } } }) });
      }
      return Promise.reject(new TypeError('Failed to fetch'));
    },
    matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, Event: function () {},
    crypto: { getRandomValues: v => v, subtle: {} }, history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
  };
  C.window = C; C.self = C; C.globalThis = C;
  vm.createContext(C);
  vm.runInContext(src, C, { filename: 'app-scripts.js' });
  const st = C.defaultState();
  st.settings.mainCurrency = 'USD';
  st.accounts = [{ id: 'a1', name: 'BTC', ticker: 'BTC', kind: 'crypto', createdAt: '2025-01-01T00:00:00.000Z' }];
  C.saveState(st);
  C.PRICE_HEAL_DELAYS_MS = [40, 80];
  C.startPriceAutoRefresh();
  const fire = (key) => (listeners[key] || []).forEach(fn => fn());
  return { C, net, doc, fire };
}

const sleep = ms => new Promise(res => setTimeout(res, ms));
async function until(check, ms, message) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await sleep(20); }
  assert.fail(message);
}

async function main() {
  // 1. Every source down: unknown, and a heal is scheduled; once a source
  //    answers, the price fills in with no user action.
  {
    const { C, net } = createApp();
    await C.refreshPrices();
    assert.equal(C.livePrices.BTC, undefined, 'no price while every source fails');
    assert.ok(C.priceAutoTimer, 'a heal refresh is scheduled');
    net.up = true;
    await until(() => C.livePrices.BTC === 60000, 8000, 'the price fills in by itself');
    assert.equal(C.priceHealStep, 0, 'the backoff resets after a success');
    assert.ok(C.priceAutoTimer, 'the periodic refresh is scheduled');
  }

  // 2. Coming back online refreshes at once.
  {
    const { C, net, fire } = createApp();
    await C.refreshPrices();
    net.up = true;
    C.PRICE_HEAL_DELAYS_MS = [600000];
    C.priceHealStep = 0;
    C.schedulePriceRefresh(true); // a long backoff: only 'online' can heal quickly
    fire('win:online');
    await until(() => C.livePrices.BTC === 60000, 8000, "the 'online' event refreshes");
  }

  // 3. A hidden tab schedules nothing; showing it again refreshes.
  {
    const { C, net, doc, fire } = createApp();
    doc.hidden = true;
    await C.refreshPrices();
    assert.equal(C.priceAutoTimer, null, 'no timer while the tab is hidden');
    net.up = true;
    doc.hidden = false;
    fire('doc:visibilitychange');
    await until(() => C.livePrices.BTC === 60000, 8000, 'becoming visible refreshes a failed price');
  }

  completed = true;
  console.log('price auto-refresh checks passed');
  process.exit(0);
}

let completed = false;
process.on('exit', code => {
  if (!completed && code === 0) {
    console.error('price auto-refresh test exited before completing');
    process.exitCode = 1;
  }
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
