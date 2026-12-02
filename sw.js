'use strict';
// Service worker: lets the installed app open with no network. It caches
// the app's own files only, never data: portfolio data lives in the
// browser's storage, and every request to another origin (prices, rates,
// sync, analytics) passes through untouched, as does every non-GET request.
//
// - Page loads (navigations) go to the network first, so an online visit
//   always gets the latest deploy; the last good app page answers offline.
//   Every app route (/, /account/<id>) is the same index.html.
// - Scripts, styles, fonts and icons carry a content checksum in their URL
//   (?v=, stamped at deploy), so a cached copy never goes stale: cache first.
// - After each fresh app page, cached files it no longer references are
//   deleted, so old deploys do not pile up.
// Served from the site root with Cache-Control: no-cache (netlify.toml), so
// a new deploy of this file is picked up on the next visit.

var SHELL_CACHE = 'plutus-shell-v1';
var SHELL_KEY = '/';
var VERSIONED = /^\/(js|css)\//;      // cached only with a ?v= checksum
var IMMUTABLE = /^\/(fonts|icons)\//;  // never change under one name (netlify.toml)

// Cache-first files: a versioned script or style, or a font or icon.
function isCacheFirst(url) {
  if (IMMUTABLE.test(url.pathname)) return true;
  return VERSIONED.test(url.pathname) && /(^|&)v=/.test(url.search.slice(1));
}

// The app page and every file it references, fetched once at install so the
// very first visit already leaves a copy that opens offline (that visit's
// own requests happen before this worker controls the page). Best effort:
// a file that fails here is cached on its next request.
function precacheShell() {
  return caches.open(SHELL_CACHE).then(function (cache) {
    return fetch(SHELL_KEY, { cache: 'no-cache' }).then(function (res) {
      if (!res || !res.ok) return null;
      return res.clone().text().then(function (html) {
        return cache.put(SHELL_KEY, res).then(function () {
          var refs = Object.keys(referencedAssets(html)).filter(function (path) {
            return isCacheFirst(new URL(path, self.location.origin));
          });
          return Promise.all(refs.map(function (path) {
            return fetch(path).then(function (r) {
              return (r && r.ok) ? cache.put(path, r) : null;
            }).catch(function () { return null; });
          }));
        });
      });
    }).catch(function () { return null; });
  });
}

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(precacheShell());
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('plutus-shell-') === 0 && k !== SHELL_CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function isAppRoute(path) {
  return path === '/' || path === '/index.html' || path === '/account' || path.indexOf('/account/') === 0;
}

// Asset URLs (path + query) an app page references.
function referencedAssets(html) {
  var out = {};
  var re = /(?:src|href)="(\/[^"]+)"/g;
  var m;
  while ((m = re.exec(html))) out[m[1]] = true;
  return out;
}

function pruneOld(cache, html) {
  var keep = referencedAssets(html);
  return cache.keys().then(function (reqs) {
    return Promise.all(reqs.map(function (req) {
      var u = new URL(req.url);
      if (!VERSIONED.test(u.pathname)) return null;
      if (keep[u.pathname + u.search]) return null;
      return cache.delete(req);
    }));
  });
}

function networkFirstPage(event, url) {
  var key = isAppRoute(url.pathname) ? SHELL_KEY : url.pathname;
  // A page address with a query is served but not stored: a drive sign-in
  // comes back with its authorization code there, and the stored response
  // would keep that address. The installed app starts at '/' (manifest).
  var store = !url.search;
  return fetch(event.request).then(function (res) {
    if (store && res && res.ok && res.type === 'basic') {
      var copy = res.clone();
      event.waitUntil(caches.open(SHELL_CACHE).then(function (cache) {
        return cache.put(key, copy.clone()).then(function () {
          if (key !== SHELL_KEY) return null;
          return copy.text().then(function (html) { return pruneOld(cache, html); });
        });
      }).catch(function () { /* the page still loads */ }));
    }
    return res;
  }, function () {
    return caches.open(SHELL_CACHE).then(function (cache) {
      return cache.match(key);
    }).then(function (hit) {
      if (hit) return hit;
      return new Response('<!DOCTYPE html><meta charset="utf-8"><title>Offline</title><p style="font-family:sans-serif;padding:2rem">You are offline and this page has not been opened on this device before.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
  });
}

function cacheFirst(event) {
  return caches.open(SHELL_CACHE).then(function (cache) {
    return cache.match(event.request).then(function (hit) {
      if (hit) return hit;
      return fetch(event.request).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          event.waitUntil(cache.put(event.request, copy).catch(function () { /* quota: served from the network */ }));
        }
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(networkFirstPage(event, url));
    return;
  }
  if (isCacheFirst(url)) event.respondWith(cacheFirst(event));
});
