#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const historySource = fs.readFileSync(path.join(__dirname, '..', 'js', 'ui', 'net-worth.js'), 'utf8');
const coversStart = historySource.indexOf('function netWorthHistorySeriesCovers(');
const coversEnd = historySource.indexOf('\nfunction netWorthHistoryCompleteSeries', coversStart);
const priceStart = historySource.indexOf('function netWorthHistorySeriesPrice(');
const priceEnd = historySource.indexOf('\n// Periods in which each symbol', priceStart);
assert.ok(coversStart >= 0 && coversEnd > coversStart, 'series coverage function is present');
assert.ok(priceStart >= 0 && priceEnd > priceStart, 'series valuation function is present');

const sandbox = { Date, Math, Promise, isFinite };
vm.createContext(sandbox);
vm.runInContext([
  historySource.slice(coversStart, coversEnd),
  historySource.slice(priceStart, priceEnd),
  'this.checkCoverage = netWorthHistorySeriesCovers;',
  'this.valueAt = netWorthHistorySeriesPrice;'
].join('\n'), sandbox);

(async function () {
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 2, 12, 56);
  const lastDailyClose = now - 37 * HOUR;
  const series = {
    currency: 'USD',
    kind: 'crypto',
    points: [{ at: lastDailyClose, price: 123.45, currency: 'USD' }]
  };

  assert.equal(sandbox.checkCoverage(series, lastDailyClose, now), true,
    'a daily archive close 37 hours old remains usable within the 48-hour boundary');
  assert.equal(await sandbox.valueAt(series, now, 'USD'), 123.45,
    'chart valuation uses the latest daily close within 48 hours');
  assert.equal(sandbox.checkCoverage(series, lastDailyClose, now + 12 * HOUR), false,
    'a daily archive close older than 48 hours is not treated as covering the range');
  assert.equal(await sandbox.valueAt(series, now + 12 * HOUR, 'USD'), null,
    'a close older than 48 hours remains unknown');

  const internalGap = {
    currency: 'USD',
    kind: 'crypto',
    points: [
      { at: lastDailyClose - 37 * HOUR, price: 100, currency: 'USD' },
      { at: lastDailyClose, price: 123.45, currency: 'USD' }
    ]
  };
  assert.equal(sandbox.checkCoverage(internalGap, internalGap.points[0].at, lastDailyClose), false,
    'the stricter 36-hour internal-gap rule is preserved');

  console.log('net worth history freshness checks passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
