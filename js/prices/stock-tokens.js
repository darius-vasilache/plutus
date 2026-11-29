'use strict';
// Last-resort live stock prices from tokenized shares traded on crypto
// exchanges: Backed xStocks and Ondo tokens on Gate, and Binance's stock
// tokens. Those exchanges answer browsers from anywhere a crypto price
// loads, so a US stock still has a market price when CNBC, Yahoo (and its
// CORS relays), Backed and Kraken are all blocked, as they can be behind a
// VPN exit (CNBC answers 403 and Yahoo 429 to datacenter addresses).
//
// Used only after every official stock source failed: a token trades around
// the clock, so outside US market hours it can sit a little above or below
// the last official close (up to about 1% over a weekend on 2026-11-29),
// while during the session it tracks the share within a few tenths.
//
// A market is listed only after its price was checked against Nasdaq's last
// sale (2026-11-29, within 2.5% over the weekend gap, with real volume).
// Same-named tokens that are another asset are left out (Gate's V, WMT, NET,
// GM, T and NU tokens were 90-100% off).

var STOCK_TOKEN_SYMBOLS = {
  // Gate SYMX_USDT (Backed xStocks)
  gateX: 'AAPL COIN CRCL GOOGL HOOD MCD MSTR NVDA QQQ SPCX SPY TSLA VTI',
  // Gate SYMON_USDT (Ondo Global Markets)
  gateON: 'AAPL ACN AGG AMD AMZN AVGO BABA COIN CRCL CSCO GOOGL HOOD JPM LLY LMT MA MCD META MSFT MSTR NFLX NVDA ' +
    'PEP PLTR QQQ SBUX SLV SPCX SPY TLT TSLA UNH',
  // Binance SYMBUSDT
  binance: 'AAPL ADBE AMC AMD AMZN APP ARM ASML AVGO BABA COIN CRCL CRM CRWD DELL GME GOOGL GS HOOD IBIT IBM INTC IWM ' +
    'JPM LLY MELI META MRNA MRVL MSFT MSTR NFLX NVDA ORCL PDD PLTR PYPL QCOM QQQ RDDT RKLB SMCI SMH SOXX SPCX SPY SQQQ ' +
    'TQQQ TSLA TSM UVXY ZM'
};
var STOCK_TOKEN_LABELS = { gateX: 'Gate xStock', gateON: 'Gate Ondo', binance: 'Binance stock token' };

function stockTokenListed(issuer, sym) {
  return (' ' + (STOCK_TOKEN_SYMBOLS[issuer] || '') + ' ').indexOf(' ' + sym + ' ') !== -1;
}

function stockTokenMarket(issuer, sym) {
  if (issuer === 'gateX') return sym + 'X_USDT';
  if (issuer === 'gateON') return sym + 'ON_USDT';
  return sym + 'BUSDT';
}

function hasStockToken(sym) {
  var s = String(sym || '').trim().toUpperCase();
  return Object.keys(STOCK_TOKEN_SYMBOLS).some(function (k) { return stockTokenListed(k, s); });
}

// Binance stock tokens for `syms`: one 24h-ticker request (closeTime shows a
// halted market), data mirror first. Resolves {SYM: {p, t}}.
function loadBinanceStockTokens(syms, f) {
  var list = syms.filter(function (s) { return stockTokenListed('binance', s); }).sort();
  if (!list.length) return Promise.resolve({});
  var markets = list.map(function (s) { return stockTokenMarket('binance', s); });
  return venueSnapshot('binance-stocks|' + markets.join(','), function () {
    function host(i) {
      if (i >= BINANCE_HOSTS.length) return [];
      return venueFetchJson(f, BINANCE_HOSTS[i] + '/api/v3/ticker/24hr?type=MINI&symbols=' +
        encodeURIComponent(JSON.stringify(markets))).then(function (rows) {
        var out = [];
        (Array.isArray(rows) ? rows : []).forEach(function (row) {
          var m = String(row && row.symbol || '');
          var at = markets.indexOf(m);
          if (at !== -1) pushObs(out, venueObs(list[at], 'USDT', row.lastPrice, row.closeTime));
        });
        return out.length ? out : host(i + 1);
      }, function () { return host(i + 1); });
    }
    return host(0);
  });
}

// Gate tokens (both issuers): one request per market up to six, else the
// full ticker list. Observations carry the issuer in `b` ('gateX:AAPL').
function loadGateStockTokens(syms, f) {
  var wanted = [];
  syms.forEach(function (s) {
    ['gateX', 'gateON'].forEach(function (k) {
      if (stockTokenListed(k, s)) wanted.push({ issuer: k, sym: s, market: stockTokenMarket(k, s) });
    });
  });
  if (!wanted.length) return Promise.resolve([]);
  var base = 'https://api.gateio.ws/api/v4/spot/tickers';
  if (wanted.length > VENUE_PER_MARKET_MAX) {
    return venueSnapshot('gate-stocks|all', function () {
      return venueFetchJson(f, base).then(function (rows) {
        var byMarket = {};
        (Array.isArray(rows) ? rows : []).forEach(function (r) { if (r && r.currency_pair) byMarket[r.currency_pair] = r; });
        var out = [];
        Object.keys(STOCK_TOKEN_SYMBOLS).forEach(function (k) {
          if (k === 'binance') return;
          STOCK_TOKEN_SYMBOLS[k].split(' ').forEach(function (s) {
            var r = byMarket[stockTokenMarket(k, s)];
            if (r) pushObs(out, venueObs(k + ':' + s, 'USDT', r.last, 0));
          });
        });
        return out;
      });
    });
  }
  return Promise.all(wanted.map(function (w) {
    return venueSnapshot('gate-stocks|' + w.market, function () {
      return venueFetchJson(f, base + '?currency_pair=' + encodeURIComponent(w.market)).then(function (rows) {
        var row = Array.isArray(rows) ? rows[0] : null;
        var o = row && row.currency_pair === w.market ? venueObs(w.issuer + ':' + w.sym, 'USDT', row.last, 0) : null;
        return o ? [o] : [];
      });
    });
  })).then(function (lists) {
    var out = [];
    lists.forEach(function (l) { out = out.concat(l || []); });
    return out;
  });
}

// USD prices from stock tokens: {SYM: usd}. Tokens quoted in USDT are
// bridged at USDT's own USD rate when Kraken or Coinbase gives one (shared
// with the crypto run), else at parity. Each issuer votes once; the votes
// are merged by consensusPrice. Never rejects; misses are absent.
function fetchStockTokenPrices(symbols) {
  var syms = [];
  (symbols || []).forEach(function (s) {
    var u = String(s || '').trim().toUpperCase();
    if (u && hasStockToken(u) && syms.indexOf(u) === -1) syms.push(u);
  });
  var f = (typeof window !== 'undefined' && window.fetch) ? window.fetch.bind(window) : null;
  if (!f || !syms.length) return Promise.resolve({});
  var bridgeVenues = PRICE_VENUES.filter(function (v) { return v.id === 'kraken' || v.id === 'coinbase'; });
  return Promise.all([
    loadBinanceStockTokens(syms, f).then(null, function () { return []; }),
    loadGateStockTokens(syms, f).then(null, function () { return []; }),
    Promise.all(bridgeVenues.map(function (v) {
      return Promise.resolve(v.load([], 'USD', f)).then(function (obs) {
        return { venue: v, rank: PRICE_VENUES.indexOf(v), obs: obs || [] };
      }, function () { return { venue: v, rank: 0, obs: [] }; });
    }))
  ]).then(function (parts) {
    var now = Date.now();
    var usdt = consensusBridges(parts[2].filter(function (e) { return e.obs.length; }), now).USDT || 1;
    var out = {};
    syms.forEach(function (s) {
      var votes = [];
      parts[0].forEach(function (o) {
        if (o.b === s && consensusFresh(o, now)) votes.push({ p: o.p * usdt, rank: 3, label: STOCK_TOKEN_LABELS.binance });
      });
      parts[1].forEach(function (o) {
        var issuer = o.b.split(':')[0];
        if (o.b === issuer + ':' + s) votes.push({ p: o.p * usdt, rank: issuer === 'gateX' ? 1 : 2, label: STOCK_TOKEN_LABELS[issuer] });
      });
      var c = consensusPrice(votes);
      if (c) {
        out[s] = c.price;
        lastPriceSources['STOCK:' + s] = c.used.map(function (v) { return v.label; });
      }
    });
    return out;
  }, function () { return {}; });
}
