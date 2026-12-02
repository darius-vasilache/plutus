#!/usr/bin/env node
'use strict';
// A promise that fails with nobody handling it reaches the error banner,
// like an uncaught error, when the failure comes from this app's own
// scripts. Not reported: failures raised by other origins' scripts
// (analytics, Google sign-in, extensions), aborted or network-less
// requests, reasons that are not errors, and anything while an error
// message is already on screen (the specific one stays; an info line does
// not hold it back). The app runs in a stubbed vm.
const assert = require('node:assert/strict');
const vm = require('node:vm');

const src = require('./app-source').appSource();
const noop = () => {};
const el = () => new Proxy(function () {}, {
  get: (target, key) => key === 'style' ? {} : key === 'classList'
    ? { add: noop, remove: noop, toggle: noop, contains: () => false }
    : key === 'querySelectorAll' ? () => [] : key === 'querySelector' ? () => null : noop,
  set: () => true,
  apply: () => el()
});
const listeners = {};
let bannerEl = null;
const C = {
  console, setTimeout: noop, clearTimeout: noop, setInterval: noop, Promise, Map, Set, BigInt, JSON, Math, Date,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: {
    getElementById: id => id === 'banner' ? bannerEl : null, addEventListener: noop, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el(), readyState: 'loading'
  },
  navigator: { userAgent: 'node' },
  location: { hash: '', href: 'https://plutus.example/', pathname: '/', origin: 'https://plutus.example' },
  addEventListener: (type, fn) => { listeners[type] = fn; },
  fetch: () => Promise.reject(new Error('no net')), matchMedia: () => ({ matches: false, addEventListener: noop }),
  requestAnimationFrame: noop, Event: function () {}, crypto: { getRandomValues: v => v, subtle: {} },
  history: { pushState: noop, replaceState: noop }, performance: { now: () => 0 }
};
C.window = C; C.self = C; C.globalThis = C;
vm.createContext(C);
vm.runInContext(src, C, { filename: 'app-scripts.js' });

assert.equal(typeof listeners.unhandledrejection, 'function', 'the app listens for unhandled rejections');
assert.equal(typeof listeners.error, 'function');
const shown = [];
C.showBanner = (msg, kind, details) => shown.push({ msg, kind, details });

function failure(name, message, stack) {
  const e = new Error(message);
  e.name = name;
  e.stack = name + ': ' + message + '\n' + stack;
  return e;
}
const OWN = '    at syncPullFlowRun (https://plutus.example/js/sync/flows.js?v=3f2a:120:11)';
const OWN_FIREFOX = 'syncPullFlowRun@https://plutus.example/js/sync/flows.js?v=3f2a:120:11';
const OTHER = '    at Ka (https://www.googletagmanager.com/gtag/js?id=G-X:310:22)';
const reject = reason => listeners.unhandledrejection({ reason, preventDefault: noop });

// Reported: a bug in the app's own code, in Chromium's and Firefox's stack formats.
reject(failure('TypeError', "Cannot read properties of undefined (reading 'qty')", OWN));
assert.equal(shown.length, 1);
assert.equal(shown[0].kind, 'error');
assert.equal(shown[0].details.title, 'App error');
assert.equal(shown[0].details.lines[0], "Cannot read properties of undefined (reading 'qty')");
assert.match(shown[0].details.lines[1], /^Version /);
reject(failure('RangeError', 'Invalid time value', OWN_FIREFOX));
assert.equal(shown.length, 2);

// Not reported.
reject(failure('TypeError', 'x is not a function', OTHER));
reject(failure('AbortError', 'The operation was aborted.', OWN));
reject(failure('TimeoutError', 'signal timed out', OWN));
reject(failure('TypeError', 'Failed to fetch', OWN));
reject(failure('TypeError', 'NetworkError when attempting to fetch resource.', OWN_FIREFOX));
reject(failure('TypeError', 'Load failed', OWN));
reject('plain text reason');
reject(undefined);
assert.equal(shown.length, 2, 'third-party, aborted, offline and non-error reasons stay quiet');

// An error line on screen stays; an info line does not hold the report back.
const banner = cls => ({ hidden: false, classList: { contains: c => cls.indexOf(c) !== -1 } });
bannerEl = banner(['show', 'error']);
reject(failure('TypeError', 'later bug', OWN));
assert.equal(shown.length, 2, 'the specific error already shown stays');
bannerEl = banner(['show', 'info']);
reject(failure('TypeError', 'later bug', OWN));
assert.equal(shown.length, 3);

// Uncaught errors keep their banner.
bannerEl = null;
listeners.error({ message: 'Uncaught ReferenceError: x is not defined' });
assert.equal(shown.length, 4);
assert.equal(shown[3].details.lines[0], 'Uncaught ReferenceError: x is not defined');
console.log('unhandled rejection checks passed');
