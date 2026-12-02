#!/usr/bin/env node
'use strict';
// Background FX fills (display conversions and the net worth chart) when the
// official sources are down. A failed fill walks the whole official chain
// (8 requests), and a ledger or the chart needs a rate per day: hundreds of
// days used to cost thousands of requests per paint. Fills now run at most
// six at a time, and a currency pair that fails three times in a row is
// paused as a whole (30 s, then longer), so an outage costs a few chains;
// other pairs keep working, a rate resets the pair, and coming back online
// retries at once. Loads the app in a stubbed vm; all figures are invented.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const noop = () => {};

let nowMs = Date.parse('2026-11-20T12:00:00Z');
class ClockDate extends Date { static now() { return nowMs; } }
const down = new Set(['usd']); // source currencies whose rates fail
let calls = 0;
const listeners = {};
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date: ClockDate,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' },
  addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  fetch: (url) => {
    calls++;
    const m = /\/rate\/([a-z]+)\/([a-z]+)\?date=([\d-]+)/.exec(url);
    if (!m || down.has(m[1])) return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ base: m[1].toUpperCase(), quote: m[2].toUpperCase(), rate: 0.9, date: m[3] }) });
  },
  matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, Event: function () {},
  crypto: { getRandomValues: a => a, subtle: {} }, history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

// Count fetchEcbRate chains running at once.
const realFetchEcbRate = C.fetchEcbRate;
let running = 0, maxRunning = 0, chains = 0;
C.fetchEcbRate = function () {
  running++; chains++; maxRunning = Math.max(maxRunning, running);
  return realFetchEcbRate.apply(this, arguments).then(r => { running--; return r; }, e => { running--; throw e; });
};
const days = [];
for (let i = 0; i < 200; i++) days.push(C.fxShiftDate('2026-11-19', -i));
const settleAll = ps => Promise.all(ps.map(p => p.then(() => 'ok', () => 'failed')));

(async () => {
  // 1. Outage, 200 days at once (a large ledger's first paint): a handful of
  //    chains, never more than six at a time, then the pair is paused.
  const first = await settleAll(days.map(d => C.fxFillRate(d, 'USD', 'EUR')));
  assert.ok(first.every(r => r === 'failed'));
  assert.ok(maxRunning <= 6, 'at most six fills at once (saw ' + maxRunning + ')');
  assert.ok(chains <= 8, 'a few chains, not one per day (saw ' + chains + ')');
  assert.ok(calls <= 8 * 8, calls + ' requests for 200 days (was 1600)');

  // 2. Paused: later paints and the chart ask nothing, for any day.
  calls = 0; chains = 0;
  await settleAll(days.map(d => C.fxFillRate(C.fxShiftDate(d, -300), 'USD', 'EUR')));
  C.run = code => vm.runInContext(code, C);
  C.run('netWorthHistoryFetchBudget = { signature: "t", remaining: 1000 };');
  const chart = await Promise.all(days.slice(0, 31).map(d => C.fetchNetWorthHistoryRate(C.fxShiftDate(d, -600), 'USD', 'EUR')));
  assert.ok(chart.every(r => r === null), 'the chart gets no rate (and no copied one)');
  assert.equal(calls, 0, 'no request while the pair is paused');

  // 3. Other pairs are not held back.
  const gbp = await C.fxFillRate('2026-11-18', 'GBP', 'EUR');
  assert.equal(gbp.rate, 0.9);

  // 4. After the pause the pair is tried again; still down, it pauses longer.
  nowMs += 30001;
  calls = 0; chains = 0;
  await settleAll(days.slice(0, 50).map(d => C.fxFillRate(C.fxShiftDate(d, -900), 'USD', 'EUR')));
  assert.ok(chains >= 1 && chains <= 8, 'tried again after 30 s (' + chains + ' chains)');
  nowMs += 30001;
  chains = 0;
  await settleAll(days.slice(0, 50).map(d => C.fxFillRate(C.fxShiftDate(d, -1200), 'USD', 'EUR')));
  assert.equal(chains, 0, 'the second pause is longer (60 s)');

  // 5. Back online: retried at once, and a rate resets the pair.
  down.delete('usd');
  (listeners.online || []).forEach(fn => fn());
  const back = await C.fxFillRate('2026-11-19', 'USD', 'EUR');
  assert.equal(back.rate, 0.9, 'back online: fetched at once');
  down.add('usd');
  chains = 0;
  await settleAll([C.fxFillRate('2026-01-05', 'USD', 'EUR'), C.fxFillRate('2026-01-06', 'USD', 'EUR')]);
  assert.equal(chains, 2, 'after a rate, failures count from zero again (no pause yet)');

  // 6. Saving a record (fetchEcbRate) is never held back by a pause.
  for (const d of ['2026-02-02', '2026-02-03', '2026-02-04']) await C.fxFillRate(d, 'USD', 'EUR').catch(noop);
  calls = 0;
  await realFetchEcbRate('2026-03-02', 'USD', 'EUR').catch(noop);
  assert.ok(calls > 0, 'a record save still asks the network');

  // 7. Working sources: everything fills, still six at a time.
  down.clear();
  C.fxFillReset();
  maxRunning = 0; chains = 0;
  const ok = await settleAll(days.slice(0, 60).map(d => C.fxFillRate(d, 'CHF', 'EUR')));
  assert.ok(ok.every(r => r === 'ok'));
  assert.equal(chains, 60, 'one chain per day');
  assert.ok(maxRunning <= 6);
  console.log('fx fill guard checks passed');
})().catch(e => { console.error(e); process.exit(1); });
