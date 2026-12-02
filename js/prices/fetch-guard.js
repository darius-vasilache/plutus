'use strict';
// Guard for background market-history requests (per-record quotes, the
// public archive, stock and commodity history): at most
// HIST_NET_MAX_INFLIGHT requests at once, a timeout on each, and a host that
// keeps failing (offline, blocked by a VPN or an ad blocker, rate limiting
// with 429, or answering 5xx) is paused instead of hammered. A large ledger
// asks for thousands of (asset, day) quotes: without this, one failing host
// turned a single paint into thousands of requests.
//
// Failures are counted per host, never per quote: HIST_HOST_FAILS_TO_PAUSE
// failures in a row pause the host for the next step of HIST_HOST_PAUSE_MS
// (the steps grow while the host keeps failing); any usable answer, a 404
// included, proves the host is up and resets it. While a host is paused its
// requests reject at once without touching the network, so the per-quote
// fallback chains move on to the next source immediately.

var HIST_NET_MAX_INFLIGHT = 4;
var HIST_NET_TIMEOUT_MS = 20000;
var HIST_HOST_FAILS_TO_PAUSE = 3;
var HIST_HOST_PAUSE_MS = [30000, 60000, 120000, 300000, 600000];

var histNetActive = 0;
var histNetQueue = [];
var histHostState = dict(); // host -> {fails, level, pausedUntil}

function histHostOf(url) {
  var m = /^https?:\/\/([^\/?#]+)/i.exec(String(url || ''));
  return m ? m[1].toLowerCase() : '';
}

function histHostPaused(host, now) {
  var s = host ? histHostState[host] : null;
  return !!(s && s.pausedUntil > (now === undefined ? Date.now() : now));
}

// Milliseconds until the host may be asked again (0 when it is not paused).
function histHostPauseLeft(host, now) {
  var s = host ? histHostState[host] : null;
  var t = (now === undefined ? Date.now() : now);
  return (s && s.pausedUntil > t) ? s.pausedUntil - t : 0;
}

function histHostFailed(host) {
  if (!host) return;
  var s = histHostState[host] || (histHostState[host] = { fails: 0, level: 0, pausedUntil: 0 });
  s.fails++;
  if (s.fails >= HIST_HOST_FAILS_TO_PAUSE) {
    s.pausedUntil = Date.now() + HIST_HOST_PAUSE_MS[Math.min(s.level, HIST_HOST_PAUSE_MS.length - 1)];
    s.level++;
    s.fails = 0;
  }
}

function histHostOk(host) {
  if (host && histHostState[host]) delete histHostState[host];
}

function histNetPump() {
  while (histNetActive < HIST_NET_MAX_INFLIGHT && histNetQueue.length) {
    var job = histNetQueue.shift();
    try { job(); } catch (e) { /* a job settles its own promise */ }
  }
}

// fetch() for background history requests. Resolves the Response like
// fetch() does (callers check res.ok themselves) or rejects: at once with
// 'host-paused' while the host is paused, with 'history-timeout' after
// HIST_NET_TIMEOUT_MS, or with the network error. 429 and 5xx answers
// resolve (the caller reads the status) but count as host failures.
function histNetFetch(url, opts) {
  var host = histHostOf(url);
  return new Promise(function (resolve, reject) {
    function run() {
      if (histHostPaused(host)) { reject(new Error('host-paused')); return; }
      var f = (typeof window !== 'undefined' && window.fetch) ? window.fetch : null;
      if (!f) { reject(new Error('no-fetch')); return; }
      histNetActive++;
      var settled = false;
      var timer = null;
      var ctrl = null;
      function release() {
        if (settled) return false;
        settled = true;
        if (timer) { try { clearTimeout(timer); } catch (e) { /* ignore */ } }
        histNetActive--;
        histNetPump();
        return true;
      }
      var o = opts;
      try {
        if (typeof AbortController !== 'undefined' && !(opts && opts.signal)) {
          ctrl = new AbortController();
          o = {};
          if (opts) Object.keys(opts).forEach(function (k) { o[k] = opts[k]; });
          o.signal = ctrl.signal;
        }
      } catch (e) { ctrl = null; o = opts; }
      try {
        timer = setTimeout(function () {
          if (!release()) return;
          try { if (ctrl) ctrl.abort(); } catch (e) { /* ignore */ }
          histHostFailed(host);
          reject(new Error('history-timeout'));
        }, HIST_NET_TIMEOUT_MS);
        if (timer && typeof timer.unref === 'function') { try { timer.unref(); } catch (e) { /* ignore */ } }
      } catch (e) { timer = null; }
      var p;
      try {
        p = o === undefined ? f.call(window, url) : f.call(window, url, o);
      } catch (e) {
        if (release()) { histHostFailed(host); reject(e); }
        return;
      }
      Promise.resolve(p).then(function (res) {
        if (!release()) return;
        var st = res ? Number(res.status) : 0;
        if (st === 429 || st >= 500) histHostFailed(host);
        else histHostOk(host);
        resolve(res);
      }, function (err) {
        if (!release()) return;
        histHostFailed(host);
        reject(err);
      });
    }
    if (histNetActive < HIST_NET_MAX_INFLIGHT) run();
    else histNetQueue.push(run);
  });
}

// Forget every pause and queued request (tests, and coming back online).
function histNetReset() {
  histHostState = dict();
}
