#!/usr/bin/env node
'use strict';
// Drive sign-in tokens follow the opt-in rule of every other sync secret:
// they are stored in this browser across sessions only with Remember
// passphrase or auto-sync on; otherwise they live in the tab's session
// storage (and come back for the same provider only). Disconnect and Clear
// all data remove them. The app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('./app-source').appSource();
const local = new Map();
const session = new Map();
const mapStore = m => ({ getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) });
const noop = () => {};
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: mapStore(local), sessionStorage: mapStore(session),
  document: { getElementById: () => null, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), body: {}, documentElement: {}, readyState: 'loading' },
  navigator: { userAgent: 'node' }, location: { hash: '', href: '', pathname: '/' }, addEventListener: noop,
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: v => v, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }, indexedDB: undefined
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

const tokens = { access: 'acc-token', refresh: 'refresh-token', expiry: Date.now() + 3600000 };
const stored = () => JSON.parse(local.get('inoculens.sync.v1'));

(async () => {
  // Nothing remembered: the token stays out of localStorage, but this tab still has it.
  const cfg = Object.assign(C.syncDefaultConfig(), { provider: 'dropbox', tokens });
  C.syncSaveConfig(cfg);
  assert.equal(stored().tokens, null, 'no long-lived token in localStorage');
  assert.ok(!local.get('inoculens.sync.v1').includes('refresh-token'));
  assert.equal(C.syncLoadConfig().tokens.refresh, 'refresh-token', 'this tab keeps its sign-in');
  assert.equal(C.syncIsConnected(C.syncLoadConfig()), true);

  // Remember passphrase on: the sign-in is stored across sessions.
  const remembered = Object.assign(C.syncLoadConfig(), { rememberPassphrase: true, passphrase: 'p' });
  C.syncSaveConfig(remembered);
  assert.equal(stored().tokens.refresh, 'refresh-token');
  assert.equal(session.has('inoculens.oauth-session.v1'), false, 'no session copy once stored');
  // Auto-sync alone counts as remembering too; turning both off moves it back.
  C.syncSaveConfig(Object.assign(C.syncLoadConfig(), { rememberPassphrase: false, autoSync: true }));
  assert.equal(stored().tokens.access, 'acc-token');
  C.syncSaveConfig(Object.assign(C.syncLoadConfig(), { autoSync: false }));
  assert.equal(stored().tokens, null);
  assert.equal(C.syncLoadConfig().tokens.access, 'acc-token');

  // A session token belongs to its provider only.
  local.set('inoculens.sync.v1', JSON.stringify(Object.assign(stored(), { provider: 'gdrive' })));
  assert.equal(C.syncLoadConfig().tokens, null, 'another provider does not inherit it');
  local.set('inoculens.sync.v1', JSON.stringify(Object.assign(stored(), { provider: 'dropbox' })));

  // Disconnect clears it.
  C.syncSaveConfig(Object.assign(C.syncLoadConfig(), { tokens: null }));
  assert.equal(C.syncLoadConfig().tokens, null);
  assert.equal(session.has('inoculens.oauth-session.v1'), false);

  // A separate Price Data sign-in follows the Records choice.
  C.priceDataSaveConfig(Object.assign(C.priceDataDefaultConfig(), { sameAsRecords: false, provider: 'dropbox', tokens }));
  assert.equal(JSON.parse(local.get('inoculens.price-data-sync.v1')).tokens, null);
  assert.equal(C.priceDataLoadConfig().tokens.access, 'acc-token');

  // Clear all data removes this tab's session sign-ins too.
  session.set('inoculens.oauth.v1', '{"state":"x"}');
  await C.wipeAllBrowserData();
  assert.equal(session.size, 0, 'session sign-ins removed');

  console.log('sync token session checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
