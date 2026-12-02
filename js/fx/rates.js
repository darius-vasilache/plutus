'use strict';
// Official exchange rates.
// Every fiat rate comes from an official reference source, taken in a fixed
// order of priority and never averaged:
//   1. the ECB euro reference rates, through Frankfurter
//      (https://api.frankfurter.dev) or, when that route fails, the same
//      fixing from the ECB's own Data Portal (data-api.ecb.europa.eu);
//   2. the Federal Reserve's H.10 rates (FRED, through Frankfurter);
//   3. the currency's own central bank (BNR for RON, the Bank of England
//      for GBP, the Swiss Federal Tax Administration for CHF), through
//      Frankfurter.
// NOTE: the legacy api.frankfurter.app host 301-redirects cross-origin and
// browsers refuse the fetch, so always use the canonical host below.
// fetchEcbRate(date, from, to) locks the rate at trade date with forward-fill:
// a weekend/holiday gap walks back up to FX_MAX_LOOKBACK_DAYS and returns
// interpolated:true with source:'<SOURCE>-'+actualFixingDate (ECB-, FED-,
// BNR-, BOE-, ESTV-). Stablecoins (USDC/USDT/DAI) are treated as 1:1 USD,
// then converted at the official USD->main rate. Each Frankfurter attempt is
// retried once on network failure; if no official source can lock the rate,
// fetchEcbRate throws Error('fx-unavailable') so the UI can ask for a manual
// rate.

var FX_STABLES = ['USDC', 'USDT', 'DAI'];
var FX_MAX_LOOKBACK_DAYS = 5;
// Frankfurter v2's provider-specific endpoint preserves the ECB fixing source.
var FX_BASE_URL = 'https://api.frankfurter.dev/v2/providers/ecb/rate';

function stableToUsd(ccy) {
  if (typeof ccy !== 'string') return false;
  return FX_STABLES.indexOf(ccy.toUpperCase()) !== -1;
}

function fxShiftDate(dateStr, deltaDays) {
  if (!isValidDateStr(dateStr)) return null;
  var parts = String(dateStr).slice(0, 10).split('-');
  var t = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (!isFinite(t)) return null;
  t += deltaDays * 86400000;
  var d = new Date(t);
  var m = d.getUTCMonth() + 1;
  var day = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
}

// Pure forward-fill helper: newest fixing at or before `date` within the
// lookback window, or null when no fixing is available (caller throws
// Error('fx-unavailable') in that case).
function pickRate(ratesByDate, date) {
  for (var back = 0; back <= FX_MAX_LOOKBACK_DAYS; back++) {
    var d = fxShiftDate(date, -back);
    if (ratesByDate && Object.prototype.hasOwnProperty.call(ratesByDate, d)) {
      var rate = Number(ratesByDate[d]);
      if (isFinite(rate) && rate > 0) { // a zero or negative fixing is garbage, never a rate
        return { rate: rate, interpolated: back > 0, date: d, source: 'ECB-' + d };
      }
    }
  }
  return null;
}

function fxFetchOnce(url, fetchImpl) {
  var f = fetchImpl || ((typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null);
  if (!f) return Promise.reject(new Error('fx-unavailable'));
  var timeoutMs = 10000;
  var timer = null;
  var raced = false;
  function cleanup() { if (timer) { try { clearTimeout(timer); } catch (e) { /* ignore */ } timer = null; } }
  var attempt;
  try {
    attempt = f(url);
  } catch (e) {
    return Promise.reject(new Error('fx-unavailable'));
  }
  if (!attempt || typeof attempt.then !== 'function') return Promise.reject(new Error('fx-unavailable'));
  var timeoutP = new Promise(function (_, reject) {
    timer = setTimeout(function () {
      if (!raced) { raced = true; reject(new Error('fx-unavailable')); }
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') { try { timer.unref(); } catch (e) { /* ignore */ } }
  });
  return Promise.race([attempt, timeoutP]).then(function (res) {
    if (raced) throw new Error('fx-unavailable');
    raced = true;
    cleanup();
    if (!res || !res.ok) {
      var err = new Error('fx-http-' + (res && res.status));
      err.fxStatus = res && res.status;
      throw err;
    }
    return res.json();
  }, function (e) {
    cleanup();
    if (e && (e.message === 'fx-unavailable' || e.fxStatus)) throw e;
    var err2 = new Error('fx-unavailable');
    throw err2;
  });
}

function fxFetchWithRetry(url, fetchImpl) {
  return fxFetchOnce(url, fetchImpl).catch(function (e) {
    if (e && e.fxStatus === 404) throw e; // missing fixing: no point retrying the same date
    return fxFetchOnce(url, fetchImpl); // retry once; a second failure propagates to the caller
  });
}

function fetchEcbRate(date, from, to) {
  if (!isValidDateStr(date)) return Promise.reject(new Error('fx-unavailable'));
  if (isFutureDateStr(date)) return Promise.reject(new Error('fx-unavailable'));
  var f = (typeof from === 'string') ? from.trim().toUpperCase() : from;
  var t = (typeof to === 'string') ? to.trim().toUpperCase() : to;
  if (!/^[A-Z]{2,10}$/.test(f || '') || !/^[A-Z]{2,10}$/.test(t || '')) {
    return Promise.reject(new Error('fx-unavailable'));
  }
  var effFrom = stableToUsd(f) ? 'USD' : f; // USDC->USD 1.0, then ECB USD->main
  var effTo = stableToUsd(t) ? 'USD' : t;
  if (effFrom === effTo) {
    return Promise.resolve({ rate: 1, interpolated: false, source: '1:1' });
  }
  // Hermetic async: capture window.fetch once per operation so concurrent
  // Keep each operation's fetch implementation stable across retries.
  var capturedFetch = (typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null;
  function attempt(d, back) {
    if (!d || !isValidDateStr(d)) return Promise.reject(new Error('fx-unavailable'));
    var url = FX_BASE_URL + '/' + encodeURIComponent(effFrom.toLowerCase()) +
      '/' + encodeURIComponent(effTo.toLowerCase()) + '?date=' + encodeURIComponent(d);
    function walkBack() {
      if (back >= FX_MAX_LOOKBACK_DAYS) throw new Error('fx-unavailable');
      var prev = fxShiftDate(d, -1);
      if (!prev) throw new Error('fx-unavailable');
      return attempt(prev, back + 1);
    }
    return fxFetchWithRetry(url, capturedFetch).then(
      function (data) {
        var rate = data && Number(data.rate);
        var responseBase = data && String(data.base || '').toUpperCase();
        var responseQuote = data && String(data.quote || '').toUpperCase();
        if ((responseBase && responseBase !== effFrom) || (responseQuote && responseQuote !== effTo)) return walkBack();
        if (isFinite(rate) && rate > 0) {
          // Frankfurter answers with the latest available fixing, which may
          // predate the requested date: pin provenance to its actual date.
          // Guard lookahead: never accept a fixing after the requested date.
          var dd = (data && typeof data.date === 'string' && isValidDateStr(data.date)) ? data.date.slice(0, 10) : d;
          if (dd > d) return walkBack();
          return { rate: rate, interpolated: back > 0 || dd !== d, source: 'ECB-' + dd };
        }
        return walkBack(); // 200 but no fixing for this date: previous close
      },
      function (e) {
        if (e && e.fxStatus === 404) return walkBack(); // ECB holiday/weekend gap
        throw new Error('fx-unavailable'); // network failure after retry
      }
    );
  }
  return attempt(date.slice(0, 10), 0).then(null, function () {
    // Frankfurter could not lock the ECB fixing: the same fixing from the
    // ECB's own Data Portal, then the other official sources.
    return fetchOfficialFallbackRate(date.slice(0, 10), effFrom, effTo, capturedFetch);
  });
}

// --- Official fallbacks -----------------------------------------------------
var ECB_DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR/D.';
// Official sources behind Frankfurter's provider routes. `codes`: the
// currencies of this app each one publishes daily. Asked in this order: FED
// H.10, the pair's own central bank (`home`), then the other central banks
// that publish both currencies (an official cross rate, e.g. USD/EUR from
// the Bank of England's USD and EUR fixings against GBP).
var OFFICIAL_FX_PROVIDERS = [
  { key: 'fred', label: 'FED', codes: ['USD', 'EUR', 'GBP', 'CHF'] },
  { key: 'bnr', label: 'BNR', codes: ['RON', 'USD', 'EUR', 'GBP', 'CHF'], home: 'RON' },
  { key: 'boe', label: 'BOE', codes: ['GBP', 'USD', 'EUR', 'CHF', 'RON'], home: 'GBP' },
  { key: 'estv', label: 'ESTV', codes: ['CHF', 'USD', 'EUR', 'GBP'], home: 'CHF' },
  { key: 'boc', label: 'BOC', codes: ['CAD', 'USD', 'EUR', 'GBP', 'CHF'] }
];

function officialProvidersFor(effFrom, effTo) {
  var covers = OFFICIAL_FX_PROVIDERS.filter(function (p) {
    return p.codes.indexOf(effFrom) !== -1 && p.codes.indexOf(effTo) !== -1;
  });
  function rank(p) {
    if (p.key === 'fred') return 0;
    if (p.home && (p.home === effFrom || p.home === effTo)) return 1;
    return 2;
  }
  return covers.map(function (p, i) { return { p: p, r: rank(p), i: i }; })
    .sort(function (a, b) { return a.r - b.r || a.i - b.i; })
    .map(function (x) { return x.p; });
}

function fxTextOnce(url, fetchImpl, timeoutMs) {
  return fetchWithTimeout(fetchImpl, url, timeoutMs || 10000).then(function (res) {
    if (!res || !res.ok) {
      var err = new Error('fx-http-' + (res && res.status));
      err.fxStatus = res && res.status;
      throw err;
    }
    return res.text();
  });
}

// ECB reference rates (units per 1 EUR) from the ECB Data Portal for
// [startDay, endDay]: { 'YYYY-MM-DD': { USD: 1.09, ... } }. Rejects on any
// failure.
function fetchEcbDataPortal(startDay, endDay, codes, fetchImpl, timeoutMs) {
  var list = [];
  codes.forEach(function (c) { if (c !== 'EUR' && list.indexOf(c) === -1 && /^[A-Z]{3}$/.test(c)) list.push(c); });
  if (!list.length) return Promise.resolve({});
  var url = ECB_DATA_URL + list.join('+') + '.EUR.SP00.A?startPeriod=' + encodeURIComponent(startDay) +
    '&endPeriod=' + encodeURIComponent(endDay) + '&format=csvdata&detail=dataonly';
  return fxTextOnce(url, fetchImpl, timeoutMs).then(function (csv) {
    var lines = String(csv || '').trim().split(/\r?\n/);
    var head = (lines.shift() || '').split(',');
    var ci = head.indexOf('CURRENCY');
    var di = head.indexOf('TIME_PERIOD');
    var vi = head.indexOf('OBS_VALUE');
    if (ci === -1 || di === -1 || vi === -1) throw new Error('fx-unavailable');
    var byDay = {};
    lines.forEach(function (line) {
      var cols = line.split(',');
      var day = cols[di];
      var v = Number(cols[vi]);
      if (!isValidDateStr(day) || !isFinite(v) || v <= 0) return;
      (byDay[day] = byDay[day] || {})[cols[ci]] = v;
    });
    return byDay;
  });
}

// from->to cross rate on `day` from ECB per-euro rates, or null.
function ecbCross(perEur, from, to) {
  var a = from === 'EUR' ? 1 : Number(perEur && perEur[from]);
  var b = to === 'EUR' ? 1 : Number(perEur && perEur[to]);
  var r = b / a;
  return isFinite(r) && r > 0 ? r : null;
}

// Newest official fixing at or before `day` (within FX_MAX_LOOKBACK_DAYS)
// from the ECB Data Portal, then FED H.10, then the home central bank, in
// that order. Resolves {rate, interpolated, source:'<SOURCE>-<fixingDay>'}.
function fetchOfficialFallbackRate(day, effFrom, effTo, fetchImpl, timeoutMs) {
  var f = fetchImpl || ((typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null);
  if (!f || !isValidDateStr(day) || effFrom === effTo) return Promise.reject(new Error('fx-unavailable'));
  var oldest = fxShiftDate(day, -FX_MAX_LOOKBACK_DAYS);
  var ecb = fetchEcbDataPortal(fxShiftDate(day, -(FX_MAX_LOOKBACK_DAYS + 2)), day, [effFrom, effTo], f, timeoutMs).then(function (byDay) {
    var days = Object.keys(byDay).filter(function (d) { return d <= day && d >= oldest; }).sort();
    for (var i = days.length - 1; i >= 0; i--) {
      var r = ecbCross(byDay[days[i]], effFrom, effTo);
      if (r) return { rate: r, interpolated: days[i] !== day, source: 'ECB-' + days[i] };
    }
    throw new Error('fx-unavailable');
  });
  return ecb.then(null, function () {
    return fetchOfficialProviders(day, effFrom, effTo, f, timeoutMs);
  });
}

// FED H.10, the home central bank, then the other central banks, through
// Frankfurter's provider routes (officialProvidersFor), taken in that order:
// the newest fixing at or before `day` within FX_MAX_LOOKBACK_DAYS.
function fetchOfficialProviders(day, effFrom, effTo, f, timeoutMs) {
  var oldest = fxShiftDate(day, -FX_MAX_LOOKBACK_DAYS);
  var providers = officialProvidersFor(effFrom, effTo);
  var answers = providers.map(function (p) {
    var url = 'https://api.frankfurter.dev/v2/providers/' + p.key + '/rate/' + encodeURIComponent(effFrom.toLowerCase()) +
      '/' + encodeURIComponent(effTo.toLowerCase()) + '?date=' + encodeURIComponent(day);
    return fetchWithTimeout(f, url, timeoutMs || 10000).then(function (res) {
      if (!res || !res.ok) throw new Error('fx-http');
      return res.json();
    }).then(function (data) {
      var base = String(data && data.base || '').toUpperCase();
      var quote = String(data && data.quote || '').toUpperCase();
      var rate = Number(data && data.rate);
      var dd = data && typeof data.date === 'string' ? data.date.slice(0, 10) : '';
      if ((base && base !== effFrom) || (quote && quote !== effTo)) return null;
      if (!isValidDateStr(dd) || dd > day || dd < oldest || !isFinite(rate) || rate <= 0) return null;
      return { rate: rate, interpolated: dd !== day, source: p.label + '-' + dd };
    }, function () { return null; });
  });
  function pick(i) {
    if (i >= answers.length) return Promise.reject(new Error('fx-unavailable'));
    return answers[i].then(function (r) { return r || pick(i + 1); });
  }
  return pick(0);
}

// ECB fixings for a whole date range in one request (Frankfurter's
// time-series endpoint), for the net worth chart, which needs a rate for
// every day it values. Resolves { 'YYYY-MM-DD': rate } for the fixing days
// the source returned (no weekends or holidays), or rejects with
// 'fx-unavailable' on any failure or an answer that is not daily fixings
// for the requested pair, so the caller can fall back to fetchEcbRate.
var FX_RANGE_URL = 'https://api.frankfurter.dev/v1/';
function fetchEcbRateRange(startDay, endDay, from, to) {
  var f = String(from || '').trim().toUpperCase();
  var t = String(to || '').trim().toUpperCase();
  var effFrom = stableToUsd(f) ? 'USD' : f;
  var effTo = stableToUsd(t) ? 'USD' : t;
  if (!isValidDateStr(startDay) || !isValidDateStr(endDay) || startDay > endDay ||
      !/^[A-Z]{3}$/.test(effFrom) || !/^[A-Z]{3}$/.test(effTo) || effFrom === effTo) {
    return Promise.reject(new Error('fx-unavailable'));
  }
  var url = FX_RANGE_URL + encodeURIComponent(startDay) + '..' + encodeURIComponent(endDay) +
    '?base=' + encodeURIComponent(effFrom) + '&symbols=' + encodeURIComponent(effTo);
  var capturedFetch = (typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null;
  return fxFetchWithRetry(url, capturedFetch).then(function (data) {
    var base = String(data && data.base || '').toUpperCase();
    var rates = data && data.rates;
    if (base !== effFrom || !rates || typeof rates !== 'object' || Array.isArray(rates)) throw new Error('fx-unavailable');
    var out = {};
    var days = Object.keys(rates).filter(function (day) {
      return isValidDateStr(day) && day >= fxShiftDate(startDay, -FX_MAX_LOOKBACK_DAYS) && day <= endDay;
    }).sort();
    days.forEach(function (day) {
      var rate = Number(rates[day] && rates[day][effTo]);
      if (isFinite(rate) && rate > 0) out[day] = rate;
    });
    var fixings = Object.keys(out).sort();
    if (!fixings.length) throw new Error('fx-unavailable');
    // Daily fixings only: a sampled series (one value a week) would hand a
    // week-old rate to the days in between.
    for (var i = 1; i < fixings.length; i++) {
      if (Date.parse(fixings[i] + 'T00:00:00Z') - Date.parse(fixings[i - 1] + 'T00:00:00Z') > FX_MAX_LOOKBACK_DAYS * 86400000) {
        throw new Error('fx-unavailable');
      }
    }
    return out;
  }).then(null, function () {
    // Same fixings from the ECB's own Data Portal.
    return fetchEcbDataPortal(fxShiftDate(startDay, -FX_MAX_LOOKBACK_DAYS), endDay, [effFrom, effTo], capturedFetch).then(function (byDay) {
      var out = {};
      Object.keys(byDay).sort().forEach(function (day) {
        var r = ecbCross(byDay[day], effFrom, effTo);
        if (r) out[day] = r;
      });
      if (!Object.keys(out).length) throw new Error('fx-unavailable');
      return out;
    });
  }).then(null, function () { throw new Error('fx-unavailable'); });
}

// Today's rate for live conversions (prices into the display fiat). Official
// sources come first, in priority order and never averaged: the ECB fixing
// (Frankfurter or the ECB Data Portal, whichever answers first, as both
// carry the same fixing), then FED H.10 and the home central bank
// (fetchOfficialFallbackRate). Only when no official source answers: four
// unofficial daily services on separate domains and CDNs, in order of
// preference but asked at once; and last, the live crypto venues' own fiat
// markets (fetchVenueFxRate). Historical accounting uses fetchEcbRate().
// Answers are shared per pair for a short while, so one refresh converting
// many quotes asks once.
var SPOT_FX_LIVE_TTL_MS = 60000;
var SPOT_FX_DAILY_TTL_MS = 10 * 60000;
var SPOT_FX_MAX_AGE_MS = 5 * 86400000; // a daily rate older than this is not "today"
var SPOT_FX_TIMEOUT_MS = 6000;
var spotFxCache = {}; // 'FROM|TO|day' -> {at, ttl, promise}

// Official tier for `day`: both ECB routes at once (first valid answer wins),
// then FED and the home central bank. Resolves {rate, source}.
function fetchSpotFxOfficial(effFrom, effTo, day, fetcher) {
  var frankfurter = fetchWithTimeout(fetcher, FX_BASE_URL + '/' + encodeURIComponent(effFrom.toLowerCase()) +
    '/' + encodeURIComponent(effTo.toLowerCase()) + '?date=' + encodeURIComponent(day), SPOT_FX_TIMEOUT_MS).then(function (res) {
    if (!res || !res.ok) throw new Error('fx-http');
    return res.json();
  }).then(function (data) {
    var base = String(data && data.base || '').toUpperCase();
    var quote = String(data && data.quote || '').toUpperCase();
    var rate = Number(data && data.rate);
    var dd = data && typeof data.date === 'string' ? data.date.slice(0, 10) : '';
    if ((base && base !== effFrom) || (quote && quote !== effTo)) throw new Error('fx-pair');
    if (dd && (dd > day || Date.now() - Date.parse(dd + 'T00:00:00Z') > SPOT_FX_MAX_AGE_MS)) throw new Error('fx-stale');
    if (!isFinite(rate) || rate <= 0) throw new Error('fx-rate');
    return { rate: rate, source: 'ECB' };
  });
  var portal = fetchEcbDataPortal(fxShiftDate(day, -(FX_MAX_LOOKBACK_DAYS + 2)), day, [effFrom, effTo], fetcher, SPOT_FX_TIMEOUT_MS).then(function (byDay) {
    var days = Object.keys(byDay).filter(function (d) { return d <= day && d >= fxShiftDate(day, -FX_MAX_LOOKBACK_DAYS); }).sort();
    for (var i = days.length - 1; i >= 0; i--) {
      var r = ecbCross(byDay[days[i]], effFrom, effTo);
      if (r) return { rate: r, source: 'ECB' };
    }
    throw new Error('fx-unavailable');
  });
  return new Promise(function (resolve, reject) {
    var failed = 0;
    [frankfurter, portal].forEach(function (p) {
      p.then(resolve, function () { if (++failed === 2) reject(new Error('fx-no-ecb')); });
    });
  }).then(null, function () {
    // fetchOfficialFallbackRate retries the Data Portal first; skip straight
    // to FED and the central banks by asking for them directly.
    return fetchOfficialProviders(day, effFrom, effTo, fetcher, SPOT_FX_TIMEOUT_MS).then(function (r) {
      return { rate: r.rate, source: r.source.split('-')[0] };
    });
  });
}

function spotFxDailySources(effFrom, effTo, day) {
  var fromLow = effFrom.toLowerCase();
  var toLow = effTo.toLowerCase();
  function recent(ms) { return !(isFinite(ms) && ms > 0) || Date.now() - ms <= SPOT_FX_MAX_AGE_MS; }
  function currencyApi(data) {
    if (data && data.date && !recent(Date.parse(String(data.date) + 'T00:00:00Z'))) return NaN;
    var rates = data && data[fromLow];
    return Number(rates && rates[toLow]);
  }
  return [
    {
      url: 'https://open.er-api.com/v6/latest/' + encodeURIComponent(effFrom),
      parse: function (data) {
        if (data && data.result && data.result !== 'success') return NaN;
        var base = String(data && data.base_code || '').toUpperCase();
        if (base && base !== effFrom) return NaN;
        if (data && data.time_last_update_unix && !recent(Number(data.time_last_update_unix) * 1000)) return NaN;
        return Number(data && data.rates && data.rates[effTo]);
      },
      name: 'ExchangeRate-API'
    },
    {
      url: 'https://latest.currency-api.pages.dev/v1/currencies/' + encodeURIComponent(fromLow) + '.json',
      parse: currencyApi,
      name: 'Currency-API'
    },
    {
      url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/' + encodeURIComponent(fromLow) + '.json',
      parse: currencyApi,
      name: 'Currency-API (jsDelivr)'
    },
    {
      url: 'https://www.floatrates.com/daily/' + encodeURIComponent(fromLow) + '.json',
      parse: function (data) {
        var row = data && data[toLow];
        if (!row || String(row.code || '').toUpperCase() !== effTo) return NaN;
        if (row.date && !recent(Date.parse(row.date))) return NaN;
        return Number(row.rate);
      },
      name: 'FloatRates'
    }
  ];
}

function fetchSpotFxDaily(effFrom, effTo, day, fetcher) {
  var sources = spotFxDailySources(effFrom, effTo, day);
  var answers = sources.map(function (source) {
    return fetchWithTimeout(fetcher, source.url, 5000).then(function (res) {
      if (!res || !res.ok) throw new Error('fx-http');
      return res.json();
    }).then(function (data) {
      var rate = source.parse(data);
      return (isFinite(rate) && rate > 0) ? { rate: rate, source: source.name } : null;
    }, function () { return null; });
  });
  function pick(i) {
    if (i >= answers.length) return Promise.reject(new Error('fx-unavailable'));
    return answers[i].then(function (r) { return r || pick(i + 1); });
  }
  return pick(0);
}

function fetchSpotFxRate(date, from, to, fetchImpl) {
  var f = String(from || '').trim().toUpperCase();
  var t = String(to || '').trim().toUpperCase();
  if (!/^[A-Z]{2,10}$/.test(f) || !/^[A-Z]{2,10}$/.test(t)) {
    return Promise.reject(new Error('fx-unavailable'));
  }
  var effFrom = stableToUsd(f) ? 'USD' : f;
  var effTo = stableToUsd(t) ? 'USD' : t;
  if (effFrom === effTo) return Promise.resolve({ rate: 1, source: '1:1' });
  var fetcher = fetchImpl || ((typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null);
  if (!fetcher) return Promise.reject(new Error('fx-unavailable'));
  var day = isValidDateStr(date) && !isFutureDateStr(date) ? date.slice(0, 10) : todayStr();
  var today = day === todayStr();
  var key = effFrom + '|' + effTo + '|' + (today ? 'live' : day);
  var hit = spotFxCache[key];
  if (hit && Date.now() - hit.at < hit.ttl) return hit.promise;
  var entry = { at: Date.now(), ttl: SPOT_FX_DAILY_TTL_MS, promise: null };
  entry.promise = fetchSpotFxOfficial(effFrom, effTo, day, fetcher).then(null, function () {
    return fetchSpotFxDaily(effFrom, effTo, day, fetcher);
  }).then(null, function () {
    if (!today || typeof fetchVenueFxRate !== 'function') throw new Error('fx-unavailable');
    return fetchVenueFxRate(effFrom, effTo, fetcher).then(function (r) { entry.ttl = SPOT_FX_LIVE_TTL_MS; return r; });
  }).then(null, function () {
    if (spotFxCache[key] === entry) delete spotFxCache[key]; // a failure is not cached
    throw new Error('fx-unavailable');
  });
  spotFxCache[key] = entry;
  return entry.promise;
}

// --- Display conversion (main-currency switching) ---
// Trades are stored native (total + currency never change). The fxLock is
// the entry-time record. For DISPLAY, every trade is converted into the
// CURRENT main currency at its HISTORICAL ECB rate (trade date), via a
// persisted cache (ECB history never changes, so entries stay valid
// forever). Live prices (current valuation) always come from refreshPrices
// in the current main. P&L = live value − historical cost, as specified.
// Fallback: if a pair is missing (offline, pre-ECB dates), the trade keeps
// its stored fxLock so the page still paints; numbers then match the old
// main and get corrected on the next online render.

var FXCACHE_KEY = 'inoculens.fxcache.v1';
// Room for multi-year chart histories (a day per pair): a smaller cap evicted
// older fixings and refetched them every session.
var FXCACHE_MAX = 6000;
var FXCACHE_KEEP = 5000;
var fxCacheStore = null; // key "date|FROM|TO" -> {rate, source}; lazy-loaded

function fxCacheKey(date, from, to) {
  return String(date) + '|' + String(from).toUpperCase() + '|' + String(to).toUpperCase();
}

// Gives localStorage room back to the portfolio itself (see saveState): drops
// the persisted copy of this rebuildable cache; the memory copy stays.
function fxCacheReleaseStorage() {
  try {
    if (typeof localStorage === 'undefined') return false;
    var had = localStorage.getItem(FXCACHE_KEY) !== null;
    localStorage.removeItem(FXCACHE_KEY);
    return had;
  } catch (e) { return false; }
}

function loadFxCache(reload) {
  if (fxCacheStore !== null && !reload) return fxCacheStore;
  fxCacheStore = {};
  try {
    var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(FXCACHE_KEY) : null;
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') fxCacheStore = parsed;
    }
  } catch (e) { fxCacheStore = {}; }
  if (fxCacheDropCopiedRates(fxCacheStore)) {
    try { localStorage.setItem(FXCACHE_KEY, JSON.stringify(fxCacheStore)); } catch (e) { /* memory copy is clean */ }
  }
  return fxCacheStore;
}

// Is `source` a real official fixing for `date`? "ECB-<fixing day>" (or
// FED-, BNR-, BOE-, ESTV-) is real when
// the fixing day is the date itself, or an earlier day with no more than
// two weekdays (holidays) up to the date and at most FX_MAX_LOOKBACK_DAYS
// back: what fetchEcbRate answers for a weekend or holiday. Other source
// names (manual, 1:1, older labels) cannot be checked and are kept.
function fxCacheSourceTrusted(date, source) {
  var label = String(source || '');
  if (label === 'Price Data') return false;
  var m = /^(?:ECB|FED|BNR|BOE|ESTV)-(\d{4}-\d{2}-\d{2})$/.exec(label);
  if (!m || !isValidDateStr(date)) return true;
  var fixing = m[1];
  var day = String(date).slice(0, 10);
  if (fixing === day) return true;
  if (fixing > day) return false;
  var weekdays = 0;
  for (var back = 0; back <= FX_MAX_LOOKBACK_DAYS; back++) {
    var d = fxShiftDate(day, -back);
    if (d === fixing) return weekdays <= 2;
    var w = new Date(d + 'T00:00:00Z').getUTCDay();
    if (w !== 0 && w !== 6) weekdays++;
  }
  return false;
}

// Drops cached rates that are not real fixings for their date: copies of an
// earlier day's rate that the chart used to store as the day's own (see
// fetchNetWorthHistoryRate) and rates copied from the shared chart series.
// They converted records and chart points at a rate from another time.
// Returns true when anything was removed.
function fxCacheDropCopiedRates(store) {
  var removed = false;
  Object.keys(store || {}).forEach(function (key) {
    var entry = store[key];
    var date = String(key).split('|')[0];
    if (!entry || !fxCacheSourceTrusted(date, entry.source)) {
      delete store[key];
      removed = true;
    }
  });
  return removed;
}

function saveFxCache() {
  try {
    if (typeof localStorage === 'undefined') return;
    var keys = Object.keys(fxCacheStore || {});
    var store = fxCacheStore;
    if (keys.length > FXCACHE_MAX) {
      // Plain objects keep insertion order for string keys: keep newest.
      store = {};
      keys.slice(keys.length - FXCACHE_KEEP).forEach(function (k) { store[k] = fxCacheStore[k]; });
      fxCacheStore = store;
    }
    localStorage.setItem(FXCACHE_KEY, JSON.stringify(store));
  } catch (e) { /* private mode / quota: memory cache still works */ }
}

function clearFxCache() {
  fxCacheStore = {};
  try { fxFillReset(); } catch (e) { /* display fills not loaded */ }
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(FXCACHE_KEY);
  } catch (e) { /* ignore */ }
}

function getCachedRate(date, from, to) {
  var f = String(from || '').toUpperCase();
  var t = String(to || '').toUpperCase();
  if (!f || !t) return null;
  if (f === t || (stableToUsd(f) && stableToUsd(t))) return { rate: 1, source: '1:1' };
  // Stablecoins are modelled 1:1 USD (see fetchEcbRate), so USD <-> USDC/USDT/
  // DAI is an exact identity, not a cached ECB fixing. It must short-circuit
  // here: the exactly-1 self-heal below would otherwise discard it, leaving the
  // pair "missing" forever — the trade kept its old-main lock in a USD view
  // (nominal numbers never converted) and the pair was refetched every paint.
  if ((f === 'USD' && stableToUsd(t)) || (stableToUsd(f) && t === 'USD')) return { rate: 1, source: '1:1' };
  var effF = stableToUsd(f) ? 'USD' : f;
  var effT = stableToUsd(t) ? 'USD' : t;
  var cache = loadFxCache();
  var hit = cache[fxCacheKey(date, f, t)] || ((effF !== f || effT !== t) ? cache[fxCacheKey(date, effF, effT)] : null);
  if (hit && isFinite(Number(hit.rate)) && Number(hit.rate) > 0 && typeof hit.source === 'string') {
    // Self-heal: a cached exactly-1 for two distinct, non-stable fiats is a
    // stale artifact, never a real ECB fixing — a 1:1 would pose as a rate
    // forever (fills skip cached pairs). Treat as missing so it refetches.
    if (Number(hit.rate) === 1 && !stableToUsd(f) && !stableToUsd(t)) return null;
    return { rate: Number(hit.rate), source: hit.source };
  }
  return null;
}

function cacheRate(date, from, to, rate, source) {
  var f = String(from || '').toUpperCase();
  var t = String(to || '').toUpperCase();
  if (!f || !t || f === t || !isFinite(Number(rate)) || Number(rate) <= 0) return;
  loadFxCache()[fxCacheKey(date, f, t)] = { rate: Number(rate), source: String(source || '') };
}
