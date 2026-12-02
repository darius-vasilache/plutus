#!/usr/bin/env node
'use strict';
// sw.js rules, with a fake worker scope: requests to other origins (prices,
// sync, analytics) and non-GET requests are never handled; app pages go to
// the network first and fall back to the cached app page offline (every
// app route shares it); versioned scripts and styles, fonts and icons are
// served cache-first, but an unversioned script is not; a fresh app page
// prunes cached scripts and styles it no longer references; and a page
// address with a query (a sign-in callback) is never stored.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ORIGIN = 'https://plutus.example';
const store = new Map(); // key (path+query) -> Response
const cacheObj = {
  match: req => Promise.resolve(store.get(keyOf(req)) ? store.get(keyOf(req)).clone() : undefined),
  put: (req, res) => { store.set(keyOf(req), res); return Promise.resolve(); },
  keys: () => Promise.resolve([...store.keys()].map(k => new Request(ORIGIN + k))),
  delete: req => Promise.resolve(store.delete(keyOf(req)))
};
function keyOf(req) {
  const u = new URL(typeof req === 'string' ? req : req.url, ORIGIN);
  return u.pathname + u.search;
}
let network = () => Promise.reject(new Error('offline'));
const listeners = {};
const scope = {
  location: new URL(ORIGIN + '/sw.js'),
  addEventListener: (type, fn) => { listeners[type] = fn; },
  skipWaiting: () => {},
  clients: { claim: () => Promise.resolve() }
};
const ctx = {
  self: scope, caches: { open: () => Promise.resolve(cacheObj), keys: () => Promise.resolve(['plutus-shell-v1']), delete: () => Promise.resolve(true) },
  fetch: (req, opts) => network(typeof req === 'string' ? new Request(ORIGIN + req) : req, opts),
  URL, Request, Response, Promise, console
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), ctx, { filename: 'sw.js' });

function dispatch(url, init) {
  const request = new Request(url, init);
  let responded = null;
  const waits = [];
  const event = {
    request,
    respondWith: p => { responded = Promise.resolve(p); },
    waitUntil: p => waits.push(p)
  };
  // Request.mode cannot be set to 'navigate' in Node: mark page loads.
  if (init && init.navigate) Object.defineProperty(request, 'mode', { value: 'navigate' });
  listeners.fetch(event);
  return { responded, settled: () => Promise.all(waits) };
}
const page = (refs) => '<!DOCTYPE html>' + refs.map(r => '<script src="' + r + '"></script>').join('');
const ok = (body) => { const r = new Response(body, { status: 200 }); Object.defineProperty(r, 'type', { value: 'basic' }); return r; };

(async () => {
  // Not handled: other origins, non-GET.
  assert.equal(dispatch('https://api.coingecko.com/api/v3/x').responded, null);
  assert.equal(dispatch(ORIGIN + '/js/app.js?v=1', { method: 'POST', body: 'x' }).responded, null);

  // Online page load: network answer, cached as the app page; old files pruned.
  store.set('/js/app.js?v=old', ok('old'));
  store.set('/js/app.js?v=new', ok('new'));
  store.set('/fonts/Inter.woff2', ok('font'));
  network = () => Promise.resolve(ok(page(['/js/app.js?v=new'])));
  const nav = dispatch(ORIGIN + '/account/abc', { navigate: true });
  assert.ok((await (await nav.responded).text()).includes('v=new'));
  await nav.settled();
  assert.ok(store.has('/'), 'every app route caches the one app page');
  assert.ok(!store.has('/js/app.js?v=old'), 'a file the page no longer references is pruned');
  assert.ok(store.has('/js/app.js?v=new'));
  assert.ok(store.has('/fonts/Inter.woff2'), 'fonts are not pruned');

  // A page address with a query (a sign-in callback carries its code there)
  // is served from the network but not stored, and prunes nothing.
  network = () => Promise.resolve(ok(page(['/js/app.js?v=callback'])));
  const callback = dispatch(ORIGIN + '/?state=plutus-dropbox-x&code=abc123', { navigate: true });
  assert.ok((await (await callback.responded).text()).includes('v=callback'));
  await callback.settled();
  assert.ok((await store.get('/').clone().text()).includes('v=new'), 'the stored app page is still the last plain one');
  assert.ok(store.has('/js/app.js?v=new'), 'nothing pruned');

  // Offline page load: the cached app page.
  network = () => Promise.reject(new Error('offline'));
  const off = dispatch(ORIGIN + '/', { navigate: true });
  assert.ok((await (await off.responded).text()).includes('v=new'), 'offline: the cached app page');
  const unknown = dispatch(ORIGIN + '/credits.html', { navigate: true });
  assert.equal((await unknown.responded).status, 503, 'a page never seen before: a plain offline notice');

  // Cache first for versioned files, fonts and icons; not for an unversioned script.
  const hit = dispatch(ORIGIN + '/js/app.js?v=new');
  assert.equal(await (await hit.responded).text(), 'new');
  assert.ok(dispatch(ORIGIN + '/icons/btc.webp').responded, 'icons are cache-first');
  assert.equal(dispatch(ORIGIN + '/js/app.js').responded, null, 'an unversioned script is left to the network');
  network = () => Promise.resolve(ok('fetched'));
  const miss = dispatch(ORIGIN + '/css/base.css?v=7');
  assert.equal(await (await miss.responded).text(), 'fetched');
  await miss.settled();
  assert.ok(store.has('/css/base.css?v=7'), 'a fetched versioned file is kept');
  console.log('service worker checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
